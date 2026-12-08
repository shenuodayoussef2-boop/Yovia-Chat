<?php
declare(strict_types=1);

/**
 * GIF search through Giphy.
 *
 * The API key lives in the database (or the GIPHY_KEY environment variable) and
 * never leaves the server: the app only ever receives result URLs. Trending is
 * cached for ten minutes and a search for two, so the free quota lasts.
 */
final class GifController
{
    private const TRENDING_TTL = 600;
    private const SEARCH_TTL = 120;
    private const MAX_SEND_BYTES = 8 * 1024 * 1024;

    /** A setting kept in the database, so a key can change without a deploy. */
    private static function setting(string $name): ?string
    {
        try {
            $value = Db::asOwner(function (PDO $pdo) use ($name): ?string {
                $st = $pdo->prepare('select value from app_settings where key = :k');
                $st->execute([':k' => $name]);
                $found = $st->fetchColumn();
                return $found === false ? null : (string) $found;
            });
        } catch (Throwable) {
            $value = null;
        }
        if ($value !== null && $value !== '') {
            return $value;
        }
        $env = Config::get($name === 'giphy_key' ? 'GIPHY_KEY' : strtoupper($name));
        return ($env === null || $env === '') ? null : $env;
    }

    private static function key(): ?string
    {
        return self::setting('giphy_key');
    }

    private static function requireKey(): string
    {
        $key = self::key();
        if ($key === null) {
            Http::error(503, 'gif_unconfigured', 'بحث الـ GIF لسه مش متظبط');
        }
        return $key;
    }

    /** One call to Giphy. Errors are ours, never Giphy's raw text. */
    private static function giphy(string $path, array $query): array
    {
        $query['api_key'] = self::requireKey();
        $url = 'https://api.giphy.com/v1/' . ltrim($path, '/') . '?' . http_build_query($query);
        $ch = curl_init($url);
        curl_setopt_array($ch, [
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_TIMEOUT => 12,
            CURLOPT_HTTPHEADER => ['Accept: application/json'],
        ]);
        $raw = curl_exec($ch);
        $status = (int) curl_getinfo($ch, CURLINFO_HTTP_CODE);
        $error = curl_error($ch);
        curl_close($ch);
        if ($raw === false || $status >= 300) {
            error_log('giphy ' . $status . ' ' . $error);
            Http::error(502, 'gif_upstream', 'مش قادر أجيب GIFs دلوقتي، جرب تاني');
        }
        $data = json_decode((string) $raw, true);
        return is_array($data) ? $data : [];
    }

    /** Only the fields the sheet needs. */
    private static function shape(array $data): array
    {
        $out = [];
        foreach ((array) ($data['data'] ?? []) as $item) {
            if (!is_array($item) || empty($item['id'])) {
                continue;
            }
            $images = (array) ($item['images'] ?? []);
            $preview = $images['fixed_width_small']['url'] ?? $images['fixed_width']['url'] ?? null;
            if (!is_string($preview) || $preview === '') {
                continue;
            }
            $out[] = [
                'id' => (string) $item['id'],
                'preview' => $preview,
                'width' => (int) ($images['fixed_width_small']['width'] ?? 200),
                'height' => (int) ($images['fixed_width_small']['height'] ?? 200),
                'title' => mb_substr((string) ($item['title'] ?? ''), 0, 80),
            ];
            if (count($out) >= 30) {
                break;
            }
        }
        return $out;
    }

    /** Serves a cached answer, or fetches once and remembers it. */
    private static function cached(string $kind, string $query, int $ttl, callable $fetch): array
    {
        $hit = null;
        try {
            $hit = Db::asOwner(function (PDO $pdo) use ($kind, $query, $ttl): ?array {
                $st = $pdo->prepare(
                    'select payload, extract(epoch from (now() - fetched_at)) as age
                     from gif_cache where kind = :k and query = :q'
                );
                $st->execute([':k' => $kind, ':q' => $query]);
                $row = $st->fetch();
                if ($row === false || (float) $row['age'] > $ttl) {
                    return null;
                }
                $decoded = json_decode((string) $row['payload'], true);
                return is_array($decoded) ? $decoded : null;
            });
        } catch (Throwable) {
            $hit = null;
        }
        if ($hit !== null) {
            return $hit;
        }

        $items = $fetch();
        try {
            Db::asOwner(function (PDO $pdo) use ($kind, $query, $items): void {
                $st = $pdo->prepare(
                    'insert into gif_cache (kind, query, payload, fetched_at)
                     values (:k, :q, :p, now())
                     on conflict (kind, query) do update set payload = excluded.payload, fetched_at = now()'
                );
                $st->execute([
                    ':k' => $kind, ':q' => $query,
                    ':p' => (string) json_encode($items, JSON_UNESCAPED_UNICODE),
                ]);
            });
        } catch (Throwable) {
            // A cache that cannot be written is not a reason to fail the search.
        }
        return $items;
    }

    /** Whether the key is in place, for the app to show or hide the button. */
    public static function state(): never
    {
        Http::json(['configured' => self::key() !== null]);
    }

    public static function trending(): never
    {
        $items = self::cached('trending', '', self::TRENDING_TTL, static function (): array {
            return self::shape(self::giphy('gifs/trending', ['limit' => 24, 'rating' => 'pg-13']));
        });
        Http::json(['gifs' => $items, 'attribution' => 'Powered By GIPHY']);
    }

    public static function search(): never
    {
        $q = trim((string) Http::query('q', ''));
        if (mb_strlen($q) > 60) {
            $q = mb_substr($q, 0, 60);
        }
        if ($q === '') {
            self::trending();
        }
        $items = self::cached('search', mb_strtolower($q), self::SEARCH_TTL, static function () use ($q): array {
            return self::shape(self::giphy('gifs/search', [
                'q' => $q, 'limit' => 24, 'rating' => 'pg-13', 'lang' => 'en',
            ]));
        });
        Http::json(['gifs' => $items, 'attribution' => 'Powered By GIPHY']);
    }

    /** Downloads the chosen GIF and sends it as an ordinary image message. */
    public static function send(string $conversationId): never
    {
        $me = Auth::user();
        $body = Http::body();
        $gifId = (string) ($body['gif_id'] ?? '');
        if (!preg_match('/^[A-Za-z0-9]{1,40}$/', $gifId)) {
            Http::error(422, 'bad_gif', 'الـ GIF ده مش معروف');
        }

        Db::asUser($me['id'], function (PDO $pdo) use ($conversationId, $me): void {
            Guard::member($pdo, $conversationId);
            Guard::notBlocked($pdo, $conversationId, $me['id']);
        });

        $detail = self::giphy('gifs/' . $gifId, []);
        $images = (array) (($detail['data']['images'] ?? []));
        $candidates = [];
        foreach (['downsized', 'fixed_height', 'original'] as $name) {
            if (!empty($images[$name]['url'])) {
                $candidates[] = (string) $images[$name]['url'];
            }
        }
        if ($candidates === []) {
            Http::error(502, 'gif_unavailable', 'الـ GIF ده مش متاح دلوقتي');
        }

        $bytes = null;
        $mime = 'image/gif';
        foreach ($candidates as $url) {
            $ch = curl_init($url);
            curl_setopt_array($ch, [
                CURLOPT_RETURNTRANSFER => true,
                CURLOPT_TIMEOUT => 20,
                CURLOPT_FOLLOWLOCATION => true,
                CURLOPT_MAXREDIRS => 3,
                CURLOPT_HTTPHEADER => ['Accept: image/*'],
            ]);
            $fetched = curl_exec($ch);
            $status = (int) curl_getinfo($ch, CURLINFO_HTTP_CODE);
            $type = (string) curl_getinfo($ch, CURLINFO_CONTENT_TYPE);
            curl_close($ch);
            if ($fetched === false || $status >= 300 || $fetched === '') {
                continue;
            }
            if (strlen((string) $fetched) > self::MAX_SEND_BYTES) {
                continue;
            }
            $bytes = (string) $fetched;
            $mime = str_starts_with($type, 'image/webp') ? 'image/webp' : 'image/gif';
            break;
        }
        if ($bytes === null) {
            Http::error(502, 'gif_too_big', 'الـ GIF ده كبير أوي، اختار واحد تاني');
        }
        $info = @getimagesize('data://' . $mime . ';base64,' . base64_encode($bytes));
        if ($info === false) {
            Http::error(502, 'gif_unreadable', 'الـ GIF ده مش مقروء، اختار واحد تاني');
        }
        $mime = (string) ($info['mime'] ?? $mime);
        $extension = $mime === 'image/webp' ? 'webp' : 'gif';

        $path = $conversationId . '/gif-' . bin2hex(random_bytes(10)) . '.' . $extension;
        Storage::put($path, $bytes, $mime);

        $message = Db::asUser($me['id'], function (PDO $pdo) use ($conversationId, $me, $path): array {
            $st = $pdo->prepare(
                'insert into messages (conversation_id, sender_id, body, image_path)
                 values (:conv, :sender, :body, :image)
                 returning id, conversation_id, sender_id, body, image_path, created_at, reply_to_id'
            );
            $st->execute([
                ':conv' => $conversationId, ':sender' => $me['id'], ':body' => '', ':image' => $path,
            ]);
            return $st->fetch() ?: [];
        });

        $message['sender_name'] = $me['display_name'];
        $message['image_url'] = Storage::signedUrl($message['image_path'] ?? null);
        $message['delivered'] = false;
        $message['read'] = false;
        $message['deleted'] = false;
        $message['sticker'] = false;
        Http::json(['message' => $message], 201);
    }

    /**
     * One-time provisioning: stores the Giphy key when the caller presents the
     * setup token. The token is deleted on success, so this closes behind itself.
     */
    public static function setup(): never
    {
        $body = Http::body();
        $token = trim((string) ($body['token'] ?? ''));
        $key = trim((string) ($body['key'] ?? ''));
        $expected = self::setting('setup_token');
        if ($expected === null || $token === '' || !hash_equals($expected, $token)) {
            Http::error(403, 'setup_denied', 'الكود ده مش صح');
        }
        if (strlen($key) < 8 || strlen($key) > 120 || preg_match('/\s/', $key)) {
            Http::error(422, 'bad_key', 'المفتاح ده شكله مش صح');
        }
        Db::asOwner(function (PDO $pdo) use ($key): void {
            $st = $pdo->prepare(
                'insert into app_settings (key, value, updated_at) values (\'giphy_key\', :v, now())
                 on conflict (key) do update set value = excluded.value, updated_at = now()'
            );
            $st->execute([':v' => $key]);
            $pdo->prepare('delete from app_settings where key = \'setup_token\'')->execute();
            $pdo->prepare('delete from gif_cache')->execute();
        });
        Http::json(['ok' => true, 'configured' => true]);
    }
}
