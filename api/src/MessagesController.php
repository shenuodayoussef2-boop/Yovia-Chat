<?php
declare(strict_types=1);

/** Reading, sending, replying to and deleting messages in one conversation. */
final class MessagesController
{
    public static function index(string $conversationId): never
    {
        $me = Auth::user();
        $limit = max(1, min(100, (int) (Http::query('limit') ?? '50')));
        $before = Http::query('before');

        $data = Db::asUser($me['id'], function (PDO $pdo) use ($conversationId, $limit, $before, $me): array {
            Guard::member($pdo, $conversationId);

            // This device just asked for the thread, so everything in it has arrived.
            $ack = $pdo->prepare('update members set last_delivered_at = now()
                                  where conversation_id = :conv and user_id = :me');
            $ack->execute([':conv' => $conversationId, ':me' => $me['id']]);

            $sql = "select m.id, m.conversation_id, m.sender_id, m.body, m.image_path, m.sticker, m.created_at,
                           m.deleted_at, m.event as event_type, m.event_via, m.reply_to_id, m.file_path, m.file_name, m.file_mime, m.file_size,
                           p.display_name as sender_name, p.is_assistant, sh.granted_at as shared_at,
                           r.body as reply_body, r.image_path as reply_image_path,
                           r.deleted_at as reply_deleted_at, rp.display_name as reply_sender
                    from messages m
                    join profiles p on p.id = m.sender_id
                    join members me on me.conversation_id = m.conversation_id and me.user_id = :me_clear
                    left join shared_history sh on sh.message_id = m.id and sh.user_id = :me_share
                    left join messages r on r.id = m.reply_to_id
                                     and (me.history_from is null or r.created_at >= me.history_from)
                    left join profiles rp on rp.id = r.sender_id
                    where m.conversation_id = :conv
                      and (me.cleared_at is null or m.created_at > me.cleared_at)
                      and (me.history_from is null or m.created_at >= me.history_from or sh.message_id is not null)
                      and not exists (select 1 from message_hides h
                                       where h.message_id = m.id and h.user_id = :me_hide)";
            $params = [':conv' => $conversationId, ':me_clear' => $me['id'], ':me_hide' => $me['id'], ':me_share' => $me['id']];
            if ($before !== null) {
                $sql .= ' and m.created_at < :before';
                $params[':before'] = $before;
            }
            $sql .= ' order by m.created_at desc limit ' . $limit;
            $st = $pdo->prepare($sql);
            $st->execute($params);
            $messages = array_reverse($st->fetchAll());

            return ['messages' => $messages, 'peer' => self::peerState($pdo, $conversationId, (string) $me['id'])];
        });

        $peer = $data['peer'];
        $deliveredAt = $peer['delivered_at'] !== null ? (int) strtotime($peer['delivered_at']) : null;
        $readAt = $peer['read_at'] !== null ? (int) strtotime($peer['read_at']) : null;

        foreach ($data['messages'] as &$message) {
            $mine = $message['sender_id'] === $me['id'];
            $ts = (int) strtotime((string) $message['created_at']);
            $deleted = $message['deleted_at'] !== null;

            $message['deleted'] = $deleted;
            $message['kind'] = $message['event_type'] !== null ? 'event' : 'message';
            $message['event'] = $message['event_type'] === null ? null : [
                'type' => $message['event_type'],
                'via' => $message['event_via'],
                'actor_id' => $message['sender_id'],
                'actor_name' => $message['sender_name'],
                'at' => $message['created_at'],
            ];
            unset($message['event_type'], $message['event_via']);
            if ($deleted) {
                // Delete-for-everyone must not leak the words, the picture or the file.
                $message['body'] = '';
                $message['image_path'] = null;
                $message['file_path'] = null;
                $message['file_name'] = null;
                $message['file_mime'] = null;
                $message['file_size'] = null;
            }
            $message['image_url'] = $deleted ? null : Storage::signedUrl($message['image_path']);
            $message['file_url'] = $deleted ? null : Storage::signedUrl($message['file_path']);
            unset($message['file_path']);
            $message['sticker'] = !$deleted && !empty($message['sticker']);
            $message['delivered'] = $mine && $deliveredAt !== null && $ts <= $deliveredAt;
            $message['read'] = $mine && $readAt !== null && $ts <= $readAt;

            $message['reply'] = null;
            if ($message['reply_to_id'] !== null) {
                $gone = $message['reply_deleted_at'] !== null;
                $message['reply'] = [
                    'id' => $message['reply_to_id'],
                    'sender' => $message['reply_sender'] !== null ? (string) $message['reply_sender'] : null,
                    'body' => $gone ? '' : mb_substr((string) $message['reply_body'], 0, 120),
                    'image' => !$gone && $message['reply_image_path'] !== null,
                    'deleted' => $gone,
                ];
            }

            unset(
                $message['reply_body'],
                $message['reply_image_path'],
                $message['reply_deleted_at'],
                $message['reply_sender'],
                $message['deleted_at']
            );
            // An admin shared this old message with this member; the client may badge it.
            $message['shared'] = $message['shared_at'] !== null;
            unset($message['shared_at']);
        }
        unset($message);

        Http::json(['messages' => $data['messages'], 'peer' => $peer]);
    }

    public static function store(string $conversationId): never
    {
        $me = Auth::user();
        $body = Http::body();
        $text = trim((string) ($body['body'] ?? ''));
        $image = isset($body['image_path']) && $body['image_path'] !== '' ? (string) $body['image_path'] : null;
        $replyTo = isset($body['reply_to_id']) && $body['reply_to_id'] !== '' ? (string) $body['reply_to_id'] : null;
        $stickerId = isset($body['sticker_id']) && $body['sticker_id'] !== '' ? (string) $body['sticker_id'] : null;

        if ($stickerId !== null) {
            // A sticker is copied into the conversation, so deleting the message
            // never touches the copy the sender keeps in their own pack.
            $sticker = Db::asOwner(function (PDO $pdo) use ($stickerId, $me): ?array {
                $st = $pdo->prepare('select path, mime from stickers where id = :id and owner_id = :user');
                $st->execute([':id' => $stickerId, ':user' => $me['id']]);
                $row = $st->fetch();
                return $row === false ? null : $row;
            });
            if ($sticker === null) {
                Http::error(404, 'not_found', 'الاستيكر ده مش موجود');
            }
            $bytes = Storage::get((string) $sticker['path']);
            if ($bytes === null) {
                Http::error(502, 'sticker_unreadable', 'مش قادر أقرا الاستيكر دلوقتي');
            }
            $ext = ['image/webp' => 'webp', 'image/apng' => 'png', 'image/png' => 'png', 'image/gif' => 'gif'][(string) $sticker['mime']] ?? 'webp';
            $image = $conversationId . '/sticker-' . bin2hex(random_bytes(10)) . '.' . $ext;
            Storage::put($image, $bytes, (string) $sticker['mime']);
            $text = '';
        }

        if ($text === '' && $image === null) {
            Http::error(422, 'empty_message', 'الرسالة فاضية');
        }
        if (mb_strlen($text) > 4000) {
            Http::error(422, 'too_long', 'الرسالة طويلة أوي');
        }
        if ($image !== null && !str_starts_with($image, $conversationId . '/')) {
            Http::error(422, 'bad_path', 'مسار الصورة مش تابع للمحادثة دي');
        }

        // A double tap, an impatient retry or two tabs must not create two
        // messages (and so two assistant replies). An identical message from the
        // same person within a few seconds is the same send, so answer with the
        // message that is already stored.
        if ($stickerId === null && $replyTo === null) {
            $dupe = Db::asUser($me['id'], function (PDO $pdo) use ($conversationId, $me, $text, $image): ?array {
                Guard::member($pdo, $conversationId);
                $st = $pdo->prepare(
                    "select id, conversation_id, sender_id, body, image_path, sticker, created_at, reply_to_id
                     from messages
                     where conversation_id = :conv and sender_id = :sender and body = :body
                       and coalesce(image_path, '') = coalesce(:image, '')
                       and created_at > now() - interval '8 seconds'
                     order by created_at desc limit 1"
                );
                $st->execute([
                    ':conv' => $conversationId,
                    ':sender' => $me['id'],
                    ':body' => $text,
                    ':image' => $image,
                ]);
                $row = $st->fetch();
                return $row === false ? null : $row;
            });
            if ($dupe !== null) {
                $dupe['sender_name'] = $me['display_name'];
                $dupe['image_url'] = Storage::signedUrl($dupe['image_path']);
                $dupe['sticker'] = !empty($dupe['sticker']);
                $dupe['delivered'] = false;
                $dupe['read'] = false;
                $dupe['deleted'] = false;
                $dupe['duplicate'] = true;
                Http::json(['message' => $dupe, 'assistant_message' => null], 200);
            }
        }

        $message = Db::asUser($me['id'], function (PDO $pdo) use ($conversationId, $me, $text, $image, $replyTo, $stickerId): array {
            Guard::member($pdo, $conversationId);
            Guard::notBlocked($pdo, $conversationId, $me['id']);
            if ($replyTo !== null) {
                self::assertReplyTarget($pdo, $conversationId, $replyTo);
            }
            $st = $pdo->prepare(
                'insert into messages (conversation_id, sender_id, body, image_path, reply_to_id, sticker)
                 values (:conv, :sender, :body, :image, :reply, :sticker)
                 returning id, conversation_id, sender_id, body, image_path, sticker, created_at, reply_to_id'
            );
            $st->execute([
                ':conv' => $conversationId,
                ':sender' => $me['id'],
                ':body' => $text,
                ':image' => $image,
                ':reply' => $replyTo,
                ':sticker' => $stickerId === null ? 'false' : 'true',
            ]);
            $row = $st->fetch();
            if ($row === false) {
                Http::error(500, 'send_failed', 'الرسالة ما اتبعتتش، جرب تاني');
            }
            $row['reply'] = $replyTo === null ? null : self::replyPreview($pdo, $replyTo);
            return $row;
        });

        $message['sender_name'] = $me['display_name'];
        $message['image_url'] = Storage::signedUrl($message['image_path']);
        $message['sticker'] = !empty($message['sticker']);
        $message['delivered'] = false;
        $message['read'] = false;
        $message['deleted'] = false;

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
    /** Search this conversation's messages, newest first. */
    public static function search(string $conversationId): never
    {
        $me = Auth::user();
        $q = trim((string) Http::query('q', ''));
        if (mb_strlen($q) > 60) {
            $q = mb_substr($q, 0, 60);
        }
        if (mb_strlen($q) < 2) {
            Http::json(['messages' => [], 'query' => $q]);
        }
        $rows = Db::asUser($me['id'], function (PDO $pdo) use ($conversationId, $me, $q): array {
            Guard::member($pdo, $conversationId);
            $st = $pdo->prepare(
                "select m.id, m.body, m.created_at, m.sender_id, p.display_name as sender_name
                 from messages m
                 join profiles p on p.id = m.sender_id
                 join members me on me.conversation_id = m.conversation_id and me.user_id = :me_clear
                 where m.conversation_id = :conv
                   and m.deleted_at is null
                   and m.body ilike :q
                   and (me.cleared_at is null or m.created_at > me.cleared_at)
                   and (me.history_from is null or m.created_at >= me.history_from
                        or exists (select 1 from shared_history s where s.message_id = m.id and s.user_id = :me_share))
                   and not exists (select 1 from message_hides h
                                    where h.message_id = m.id and h.user_id = :me_hide)
                 order by m.created_at desc
                 limit 50"
            );
            $st->execute([
                ':conv' => $conversationId, ':me_clear' => $me['id'], ':me_hide' => $me['id'],
                ':me_share' => $me['id'], ':q' => '%' . $q . '%',
            ]);
            return $st->fetchAll();
        });
        Http::json(['messages' => $rows, 'query' => $q]);
    }

    public static function upload(string $conversationId): never
    {
        $me = Auth::user();
        if (!isset($_FILES['file']) || !is_array($_FILES['file']) || ($_FILES['file']['error'] ?? UPLOAD_ERR_NO_FILE) !== UPLOAD_ERR_OK) {
            Http::error(422, 'no_file', 'مفيش صورة مرفوعة');
        }
        $file = $_FILES['file'];
        if ((int) $file['size'] > 4 * 1024 * 1024) {
            Http::error(422, 'too_big', 'الصورة أكبر من 4 ميجا، جرب صورة أصغر');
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

        $replyTo = isset($_POST['reply_to_id']) && $_POST['reply_to_id'] !== '' ? (string) $_POST['reply_to_id'] : null;

        Db::asUser($me['id'], function (PDO $pdo) use ($conversationId, $replyTo, $me): void {
            Guard::member($pdo, $conversationId);
            Guard::notBlocked($pdo, $conversationId, $me['id']);
            if ($replyTo !== null) {
                self::assertReplyTarget($pdo, $conversationId, $replyTo);
            }
        });

        $path = $conversationId . '/' . bin2hex(random_bytes(12)) . '.' . $extension;
        $bytes = (string) file_get_contents((string) $file['tmp_name']);
        Storage::put($path, $bytes, $mime);

        $body = trim((string) ($_POST['body'] ?? ''));
        try {
            $message = Db::asUser($me['id'], function (PDO $pdo) use ($conversationId, $me, $path, $body, $replyTo): array {
            $st = $pdo->prepare(
                'insert into messages (conversation_id, sender_id, body, image_path, reply_to_id)
                 values (:conv, :sender, :body, :image, :reply)
                 returning id, conversation_id, sender_id, body, image_path, created_at, reply_to_id'
            );
            $st->execute([
                ':conv' => $conversationId,
                ':sender' => $me['id'],
                ':body' => $body,
                ':image' => $path,
                ':reply' => $replyTo,
            ]);
                $row = $st->fetch() ?: [];
                if ($replyTo !== null && $row !== []) {
                    $row['reply'] = self::replyPreview($pdo, $replyTo);
                }
                return $row;
            });
        } catch (Throwable $e) {
            Storage::remove($path);
            throw $e;
        }

        $message['sender_name'] = $me['display_name'];
        $message['image_url'] = Storage::signedUrl($message['image_path'] ?? null);
        $message['delivered'] = false;
        $message['read'] = false;
        $message['deleted'] = false;
        Http::json(['message' => $message], 201);
    }

    /**
     * Any other kind of file: a document, a PDF, a zip. Kept in the same private
     * bucket as pictures, with the name, type and size kept on the row so the
     * thread can show a file row instead of a picture.
     */
    public static function uploadFile(string $conversationId): never
    {
        $me = Auth::user();
        if (!isset($_FILES['file']) || !is_array($_FILES['file']) || ($_FILES['file']['error'] ?? UPLOAD_ERR_NO_FILE) !== UPLOAD_ERR_OK) {
            Http::error(422, 'no_file', 'مفيش ملف مرفوع');
        }
        $file = $_FILES['file'];
        $size = (int) $file['size'];
        if ($size <= 0) {
            Http::error(422, 'empty_file', 'الملف فاضي');
        }
        // 4 MB: the host rejects request bodies over about 4.5 MB before our code
        // runs, so anything larger has to be refused here with a clear message.
        if ($size > 4 * 1024 * 1024) {
            Http::error(422, 'too_big', 'الملف أكبر من 4 ميجا، جرب ملف أصغر');
        }

        $name = self::safeFileName((string) ($file['name'] ?? 'file'));
        $mime = '';
        if (function_exists('finfo_open')) {
            $finfo = finfo_open(FILEINFO_MIME_TYPE);
            if ($finfo !== false) {
                $mime = (string) finfo_file($finfo, (string) $file['tmp_name']);
                finfo_close($finfo);
            }
        }
        if ($mime === '') {
            $mime = (string) ($file['type'] ?? 'application/octet-stream');
        }
        if ($mime === '') {
            $mime = 'application/octet-stream';
        }
        $extension = strtolower((string) pathinfo($name, PATHINFO_EXTENSION));
        if (preg_match('/^[a-z0-9]{1,10}$/', $extension) !== 1) {
            $extension = 'bin';
        }

        $replyTo = isset($_POST['reply_to_id']) && $_POST['reply_to_id'] !== '' ? (string) $_POST['reply_to_id'] : null;

        Db::asUser($me['id'], function (PDO $pdo) use ($conversationId, $replyTo, $me): void {
            Guard::member($pdo, $conversationId);
            Guard::notBlocked($pdo, $conversationId, $me['id']);
            if ($replyTo !== null) {
                self::assertReplyTarget($pdo, $conversationId, $replyTo);
            }
        });

        $path = $conversationId . '/file-' . bin2hex(random_bytes(12)) . '.' . $extension;
        Storage::put($path, (string) file_get_contents((string) $file['tmp_name']), $mime);

        $body = trim((string) ($_POST['body'] ?? ''));
        try {
            $message = Db::asUser($me['id'], function (PDO $pdo) use ($conversationId, $me, $path, $body, $replyTo, $name, $mime, $size): array {
                $st = $pdo->prepare(
                'insert into messages (conversation_id, sender_id, body, file_path, file_name, file_mime, file_size, reply_to_id)
                 values (:conv, :sender, :body, :path, :name, :mime, :size, :reply)
                 returning id, conversation_id, sender_id, body, file_path, file_name, file_mime, file_size, created_at, reply_to_id'
            );
                $st->execute([
                    ':conv' => $conversationId,
                    ':sender' => $me['id'],
                    ':body' => $body,
                    ':path' => $path,
                    ':name' => $name,
                    ':mime' => $mime,
                    ':size' => $size,
                    ':reply' => $replyTo,
                ]);
                $row = $st->fetch() ?: [];
                if ($replyTo !== null && $row !== []) {
                    $row['reply'] = self::replyPreview($pdo, $replyTo);
                }
                return $row;
            });
        } catch (Throwable $e) {
            // The row never landed, so the stored file would be orphaned.
            Storage::remove($path);
            throw $e;
        }

        $message['sender_name'] = $me['display_name'];
        $message['image_url'] = null;
        $message['file_url'] = Storage::signedUrl($message['file_path'] ?? null);
        unset($message['file_path']);
        $message['delivered'] = false;
        $message['read'] = false;
        $message['deleted'] = false;
        Http::json(['message' => $message], 201);
    }

    /** A display name only: no folders, no control characters, never empty. */
    private static function safeFileName(string $raw): string
    {
        $name = str_replace('\\', '/', $raw);
        $name = (string) substr((string) strrchr('/' . $name, '/'), 1);
        $name = preg_replace('/[\x00-\x1F\x7F]/u', '', $name) ?? '';
        $name = trim($name);
        if ($name === '') {
            $name = 'file';
        }
        if (mb_strlen($name) > 120) {
            $extension = (string) pathinfo($name, PATHINFO_EXTENSION);
            $base = $extension !== '' ? mb_substr($name, 0, 100) : mb_substr($name, 0, 120);
            $name = $base;
        }
        return $name;
    }

    /**
     * Delete a message: scope=me hides it for the caller only, scope=all wipes the
     * text and the picture for everyone and is refused unless the caller sent it.
     */
    public static function destroy(string $conversationId, string $messageId): never
    {
        $me = Auth::user();
        $scope = Http::query('scope') === 'all' ? 'all' : 'me';

        if ($scope === 'me') {
            $ok = Db::asOwner(function (PDO $pdo) use ($conversationId, $messageId, $me): bool {
                $st = $pdo->prepare('select 1 from members where conversation_id = :conv and user_id = :me');
                $st->execute([':conv' => $conversationId, ':me' => $me['id']]);
                if ($st->fetchColumn() === false) {
                    return false;
                }
                $st = $pdo->prepare('select 1 from messages where id = :msg and conversation_id = :conv');
                $st->execute([':msg' => $messageId, ':conv' => $conversationId]);
                if ($st->fetchColumn() === false) {
                    return false;
                }
                $st = $pdo->prepare('insert into message_hides (user_id, message_id) values (:me, :msg)
                                     on conflict (user_id, message_id) do nothing');
                $st->execute([':me' => $me['id'], ':msg' => $messageId]);
                return true;
            });
            if (!$ok) {
                Http::error(404, 'not_found', 'الرسالة دي مش موجودة في المحادثة');
            }
            Http::json(['ok' => true, 'scope' => 'me']);
        }

        $stored = Db::asOwner(function (PDO $pdo) use ($conversationId, $messageId, $me): ?array {
            $st = $pdo->prepare('select image_path, file_path from messages
                                 where id = :msg and conversation_id = :conv and sender_id = :me and deleted_at is null and event is null');
            $st->execute([':msg' => $messageId, ':conv' => $conversationId, ':me' => $me['id']]);
            $row = $st->fetch();
            if ($row === false) {
                return null;
            }
            // Soft delete: the words and the file stay for 30 days so the trash
            // can restore them. Reads already hide deleted rows from the thread.
            $up = $pdo->prepare('update messages set deleted_at = now()
                                 where id = :msg and conversation_id = :conv and sender_id = :me');
            $up->execute([':msg' => $messageId, ':conv' => $conversationId, ':me' => $me['id']]);
            return [
                $row['image_path'] !== null ? (string) $row['image_path'] : '',
                $row['file_path'] !== null ? (string) $row['file_path'] : '',
            ];
        });

        if ($stored === null) {
            Http::error(404, 'not_found', 'مش هتقدر تمسح الرسالة دي للكل، امسحها عندك بس');
        }
        // The stored file stays with the row for the 30 days; the purge removes both.
        Http::json(['ok' => true, 'scope' => 'all', 'trash_days' => 30]);
    }

    /** Clears this conversation for the caller only. The other side keeps it. */
    public static function clear(string $conversationId): never
    {
        $me = Auth::user();
        Db::asUser($me['id'], function (PDO $pdo) use ($conversationId, $me): void {
            Guard::member($pdo, $conversationId);
            $st = $pdo->prepare('update members set cleared_at = now(), last_read_at = now()
                                 where conversation_id = :conv and user_id = :me');
            $st->execute([':conv' => $conversationId, ':me' => $me['id']]);
        });
        Http::json(['ok' => true]);
    }

    /** What the other side has delivered and read, for the sender's ticks. */
    private static function peerState(PDO $pdo, string $conversationId, string $meId): array
    {
        $st = $pdo->prepare(
            'select m.last_delivered_at, m.read_shared_at,
                    p.last_seen_at, p.read_receipts, p.last_seen_visible
             from members m join profiles p on p.id = m.user_id
             where m.conversation_id = :conv and m.user_id <> :me'
        );
        $st->execute([':conv' => $conversationId, ':me' => $meId]);
        $others = $st->fetchAll();

        $peer = [
            'delivered_at' => null,
            'read_at' => null,
            'last_seen_at' => null,
            'read_receipts' => true,
            'others' => count($others),
        ];
        if (!$others) {
            return $peer;
        }

        // In a group every other member has to reach the message, so one missing
        // timestamp means "not delivered yet" rather than "delivered to some".
        $delivered = [];
        $read = [];
        foreach ($others as $other) {
            $delivered[] = $other['last_delivered_at'] !== null ? (int) strtotime((string) $other['last_delivered_at']) : null;
            $read[] = $other['read_shared_at'] !== null ? (int) strtotime((string) $other['read_shared_at']) : null;
        }
        $peer['delivered_at'] = in_array(null, $delivered, true) ? null : gmdate('c', min($delivered));
        $peer['read_at'] = in_array(null, $read, true) ? null : gmdate('c', min($read));

        if (count($others) === 1) {
            $other = $others[0];
            $peer['read_receipts'] = (bool) $other['read_receipts'];
            if ($other['last_seen_visible'] && $other['last_seen_at'] !== null) {
                $peer['last_seen_at'] = gmdate('c', (int) strtotime((string) $other['last_seen_at']));
            }
        }
        return $peer;
    }

    private static function assertReplyTarget(PDO $pdo, string $conversationId, string $replyTo): void
    {
        $st = $pdo->prepare('select 1 from messages where id = :id and conversation_id = :conv');
        $st->execute([':id' => $replyTo, ':conv' => $conversationId]);
        if ($st->fetchColumn() === false) {
            Http::error(422, 'bad_reply', 'الرسالة اللي بترد عليها مش في المحادثة دي');
        }
    }

    private static function replyPreview(PDO $pdo, string $messageId): ?array
    {
        $st = $pdo->prepare(
            'select m.body, m.image_path, m.file_name, m.deleted_at, p.display_name
             from messages m join profiles p on p.id = m.sender_id
             where m.id = :id'
        );
        $st->execute([':id' => $messageId]);
        $row = $st->fetch();
        if ($row === false) {
            return null;
        }
        $gone = $row['deleted_at'] !== null;
        return [
            'id' => $messageId,
            'sender' => (string) $row['display_name'],
            'body' => $gone ? '' : mb_substr((string) $row['body'], 0, 120),
            'image' => !$gone && $row['image_path'] !== null,
            'file' => !$gone && $row['file_name'] !== null,
            'deleted' => $gone,
        ];
    }
}
