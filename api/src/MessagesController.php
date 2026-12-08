<?php
declare(strict_types=1);

/** Reading and sending messages in one conversation. */
final class MessagesController
{
    public static function index(string $conversationId): never
    {
        $me = Auth::user();
        $limit = max(1, min(100, (int) (Http::query('limit') ?? '50')));
        $before = Http::query('before');

        $messages = Db::asUser($me['id'], function (PDO $pdo) use ($conversationId, $limit, $before): array {
            Guard::member($pdo, $conversationId);
            $sql = "select m.id, m.conversation_id, m.sender_id, m.body, m.image_path, m.created_at,
                           p.display_name as sender_name, p.avatar_path as sender_avatar, p.is_assistant
                    from messages m join profiles p on p.id = m.sender_id
                    where m.conversation_id = :conv";
            $params = [':conv' => $conversationId];
            if ($before !== null) {
                $sql .= ' and m.created_at < :before';
                $params[':before'] = $before;
            }
            $sql .= ' order by m.created_at desc limit ' . $limit;
            $st = $pdo->prepare($sql);
            $st->execute($params);
            return array_reverse($st->fetchAll());
        });

        foreach ($messages as &$message) {
            $message['image_url'] = Storage::signedUrl($message['image_path']);
        }
        unset($message);

        Http::json(['messages' => $messages]);
    }

    public static function store(string $conversationId): never
    {
        $me = Auth::user();
        $body = Http::body();
        $text = trim((string) ($body['body'] ?? ''));
        $image = isset($body['image_path']) && $body['image_path'] !== '' ? (string) $body['image_path'] : null;

        if ($text === '' && $image === null) {
            Http::error(422, 'empty_message', 'الرسالة فاضية');
        }
        if (mb_strlen($text) > 4000) {
            Http::error(422, 'too_long', 'الرسالة طويلة أوي');
        }
        if ($image !== null && !str_starts_with($image, $conversationId . '/')) {
            Http::error(422, 'bad_path', 'مسار الصورة مش تابع للمحادثة دي');
        }

        $message = Db::asUser($me['id'], function (PDO $pdo) use ($conversationId, $me, $text, $image): array {
            Guard::member($pdo, $conversationId);
            $st = $pdo->prepare(
                'insert into messages (conversation_id, sender_id, body, image_path)
                 values (:conv, :sender, :body, :image)
                 returning id, conversation_id, sender_id, body, image_path, created_at'
            );
            $st->execute([
                ':conv' => $conversationId,
                ':sender' => $me['id'],
                ':body' => $text,
                ':image' => $image,
            ]);
            $row = $st->fetch();
            if ($row === false) {
                Http::error(500, 'send_failed', 'الرسالة ما اتبعتتش، جرب تاني');
            }
            return $row;
        });

        $message['sender_name'] = $me['display_name'];
        $message['image_url'] = Storage::signedUrl($message['image_path']);

        // Wake the other side's phones. Fire and forget: a slow push service
        // must never hold up the message itself.
        try {
            Db::asOwner(function (PDO $pdo) use ($conversationId, $me): void {
                Push::notifyConversation($pdo, $conversationId, (string) $me['id']);
            });
        } catch (Throwable $e) {
            error_log('yovia: push notify failed: ' . $e->getMessage());
        }

        $reply = null;
        try {
            $reply = Db::asOwner(function (PDO $pdo) use ($conversationId, $me, $text): ?array {
                return Assistant::maybeReply($pdo, $conversationId, (string) $me['id'], $text);
            });
        } catch (Throwable $e) {
            error_log('yovia: assistant reply failed: ' . $e->getMessage());
        }

        Http::json(['message' => $message, 'assistant_message' => $reply], 201);
    }

    /** Upload an image for this conversation and send it as a message. */
    public static function upload(string $conversationId): never
    {
        $me = Auth::user();
        if (!isset($_FILES['file']) || !is_array($_FILES['file']) || ($_FILES['file']['error'] ?? UPLOAD_ERR_NO_FILE) !== UPLOAD_ERR_OK) {
            Http::error(422, 'no_file', 'مفيش صورة مرفوعة');
        }
        $file = $_FILES['file'];
        if ((int) $file['size'] > 5 * 1024 * 1024) {
            Http::error(422, 'too_big', 'الصورة أكبر من 5 ميجا');
        }
        $info = @getimagesize((string) $file['tmp_name']);
        if ($info === false) {
            Http::error(422, 'not_image', 'الملف ده مش صورة');
        }
        $mime = (string) ($info['mime'] ?? 'application/octet-stream');
        $extension = match ($mime) {
            'image/png' => 'png',
            'image/webp' => 'webp',
            'image/gif' => 'gif',
            default => 'jpg',
        };

        Db::asUser($me['id'], function (PDO $pdo) use ($conversationId): void {
            Guard::member($pdo, $conversationId);
        });

        $path = $conversationId . '/' . bin2hex(random_bytes(12)) . '.' . $extension;
        $bytes = (string) file_get_contents((string) $file['tmp_name']);
        Storage::put($path, $bytes, $mime);

        $body = trim((string) ($_POST['body'] ?? ''));
        $message = Db::asUser($me['id'], function (PDO $pdo) use ($conversationId, $me, $path, $body): array {
            $st = $pdo->prepare(
                'insert into messages (conversation_id, sender_id, body, image_path)
                 values (:conv, :sender, :body, :image)
                 returning id, conversation_id, sender_id, body, image_path, created_at'
            );
            $st->execute([':conv' => $conversationId, ':sender' => $me['id'], ':body' => $body, ':image' => $path]);
            return $st->fetch() ?: [];
        });

        $message['sender_name'] = $me['display_name'];
        $message['image_url'] = Storage::signedUrl($message['image_path'] ?? null);
        Http::json(['message' => $message], 201);
    }
}
