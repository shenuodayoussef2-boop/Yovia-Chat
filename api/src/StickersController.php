<?php
declare(strict_types=1);

/** Sticker packs: one set per person, files in the same private bucket as chat images. */
final class StickersController
{
    private const MAX_BYTES = 512 * 1024;
    private const MIME = ['image/webp', 'image/apng', 'image/png', 'image/gif'];

    /** Every pack I own, with a short-lived link for each sticker. */
    public static function index(): never
    {
        $me = Auth::user();
        $rows = Db::asOwner(function (PDO $pdo) use ($me): array {
            $st = $pdo->prepare(
                'select s.id, s.pack_id, s.path, s.mime, s.animated, s.created_at,
                        p.name as pack_name
                 from stickers s join sticker_packs p on p.id = s.pack_id
                 where p.user_id = :user
                 order by p.created_at, s.created_at'
            );
            $st->execute([':user' => $me['id']]);
            return $st->fetchAll();
        });

        $packs = [];
        foreach ($rows as $row) {
            $id = (string) $row['pack_id'];
            if (!isset($packs[$id])) {
                $packs[$id] = ['id' => $id, 'name' => (string) $row['pack_name'], 'stickers' => []];
            }
            $packs[$id]['stickers'][] = [
                'id' => (string) $row['id'],
                'mime' => (string) $row['mime'],
                'animated' => (bool) $row['animated'],
                'url' => Storage::signedUrl((string) $row['path'], 3600),
            ];
        }

        Http::json(['packs' => array_values($packs)]);
    }

    /** Makes an empty pack. */
    public static function createPack(): never
    {
        $me = Auth::user();
        $body = Http::body();
        $name = trim((string) ($body['name'] ?? ''));
        if ($name === '') { $name = 'باك استيكرات'; }
        if (mb_strlen($name) > 40) { $name = mb_substr($name, 0, 40); }

        $row = Db::asOwner(function (PDO $pdo) use ($me, $name): array {
            $st = $pdo->prepare('insert into sticker_packs (user_id, name) values (:user, :name)
                                 returning id, name, created_at');
            $st->execute([':user' => $me['id'], ':name' => $name]);
            return $st->fetch() ?: [];
        });

        Http::json(['pack' => $row], 201);
    }

    /** Adds one sticker, sent as a data URL so the phone posts a single body. */
    public static function upload(): never
    {
        $me = Auth::user();
        $body = Http::body();
        $packId = Http::requireString($body, 'pack_id', 40);
        $dataUrl = (string) ($body['data_url'] ?? '');

        if (!preg_match('#^data:(image/[a-z.+]+);base64,(.+)$#', $dataUrl, $m)) {
            Http::error(422, 'bad_image', 'الملف ده مش صورة مفهومة');
        }
        $mime = strtolower($m[1]);
        if (!in_array($mime, self::MIME, true)) {
            Http::error(422, 'bad_type', 'الاستيكر لازم يكون webp أو apng أو png أو gif');
        }
        $bytes = base64_decode($m[2], true);
        if ($bytes === false || $bytes === '') {
            Http::error(422, 'bad_image', 'الملف فاضي أو مش سليم');
        }
        if (strlen($bytes) > self::MAX_BYTES) {
            Http::error(413, 'too_big', 'الاستيكر كبير أوي، خليه أقل من 512 كيلو');
        }

        $owner = Db::asOwner(function (PDO $pdo) use ($me, $packId): bool {
            $st = $pdo->prepare('select 1 from sticker_packs where id = :id and user_id = :user');
            $st->execute([':id' => $packId, ':user' => $me['id']]);
            return (bool) $st->fetchColumn();
        });
        if (!$owner) {
            Http::error(404, 'not_found', 'الباك ده مش موجود');
        }

        $ext = ['image/webp' => 'webp', 'image/apng' => 'png', 'image/png' => 'png', 'image/gif' => 'gif'][$mime];
        $animated = $mime === 'image/apng' || $mime === 'image/gif'
            || ($mime === 'image/webp' && strpos($bytes, 'ANIM') !== false);
        $path = 'stickers/' . $me['id'] . '/' . bin2hex(random_bytes(10)) . '.' . $ext;

        Storage::put($path, $bytes, $mime);

        $row = Db::asOwner(function (PDO $pdo) use ($me, $packId, $path, $mime, $animated): array {
            $st = $pdo->prepare('insert into stickers (pack_id, owner_id, path, mime, animated)
                                 values (:pack, :owner, :path, :mime, :animated)
                                 returning id, pack_id, mime, animated, created_at');
            $st->execute([
                ':pack' => $packId, ':owner' => $me['id'], ':path' => $path,
                ':mime' => $mime, ':animated' => $animated ? 'true' : 'false',
            ]);
            return $st->fetch() ?: [];
        });

        $row['url'] = Storage::signedUrl($path, 3600);
        Http::json(['sticker' => $row], 201);
    }

    /** Removes a sticker and its file. */
    public static function destroy(string $stickerId): never
    {
        $me = Auth::user();
        $path = Db::asOwner(function (PDO $pdo) use ($me, $stickerId): ?string {
            $st = $pdo->prepare('select path from stickers where id = :id and owner_id = :user');
            $st->execute([':id' => $stickerId, ':user' => $me['id']]);
            $found = $st->fetchColumn();
            if ($found === false) {
                return null;
            }
            $del = $pdo->prepare('delete from stickers where id = :id and owner_id = :user');
            $del->execute([':id' => $stickerId, ':user' => $me['id']]);
            return (string) $found;
        });

        if ($path === null) {
            Http::error(404, 'not_found', 'الاستيكر ده مش موجود');
        }
        Storage::remove($path);
        Http::json(['ok' => true]);
    }
}
