<?php
declare(strict_types=1);

/**
 * Web Push (VAPID) sender.
 *
 * The push itself carries no payload: it is a "tickle". The service worker
 * wakes up, asks the API who wrote, and shows the notification. That keeps the
 * message encryption out of PHP entirely, which matters because the AES-GCM
 * part of Web Push needs an ECDH primitive PHP does not expose.
 */
final class Push
{
    /** The public key the browser subscribes with (base64url, uncompressed point). */
    public static function publicKey(): string
    {
        return self::keys()['public'];
    }

    /**
     * The VAPID key pair: from the environment when it is set there, otherwise
     * generated once on first use and kept in app_settings, so a deploy needs
     * no key handling at all.
     */
    private static function keys(): array
    {
        static $cached = null;
        if ($cached !== null) {
            return $cached;
        }

        $public = Config::get('VAPID_PUBLIC_KEY');
        $private = Config::get('VAPID_PRIVATE_KEY');
        if ($public !== null && $private !== null) {
            return $cached = ['public' => $public, 'private' => $private];
        }

        $stored = Db::asOwner(function (PDO $pdo): array {
            $st = $pdo->prepare("select key, value from app_settings where key in ('vapid_public', 'vapid_private')");
            $st->execute();
            $rows = [];
            foreach ($st->fetchAll() as $row) {
                $rows[$row['key']] = $row['value'];
            }
            return $rows;
        });

        if (isset($stored['vapid_public'], $stored['vapid_private'])) {
            return $cached = ['public' => $stored['vapid_public'], 'private' => $stored['vapid_private']];
        }

        $pair = self::generate();
        Db::asOwner(function (PDO $pdo) use ($pair): void {
            $st = $pdo->prepare('insert into app_settings (key, value) values (:key, :value)
                                 on conflict (key) do update set value = excluded.value, updated_at = now()');
            $st->execute([':key' => 'vapid_public', ':value' => $pair['public']]);
            $st->execute([':key' => 'vapid_private', ':value' => $pair['private']]);
        });

        return $cached = $pair;
    }

    /** A fresh P-256 key pair, private key as a PEM with literal \n escapes. */
    private static function generate(): array
    {
        $key = openssl_pkey_new(['private_key_type' => OPENSSL_KEYTYPE_EC, 'curve_name' => 'prime256v1']);
        if ($key === false) {
            throw new RuntimeException('could not create a VAPID key pair');
        }
        $details = openssl_pkey_get_details($key);
        openssl_pkey_export($key, $pem);

        return [
            'public' => self::b64("\x04" . $details['ec']['x'] . $details['ec']['y']),
            'private' => str_replace("\n", '\n', trim($pem)),
        ];
    }

    /** Send one empty push. Returns true when the push service accepted it. */
    public static function send(array $subscription): bool
    {
        $endpoint = (string) ($subscription['endpoint'] ?? '');
        if ($endpoint === '') {
            return false;
        }

        $curl = curl_init($endpoint);
        curl_setopt_array($curl, [
            CURLOPT_POST => true,
            CURLOPT_POSTFIELDS => '',
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_TIMEOUT => 3,
            CURLOPT_HTTPHEADER => [
                'TTL: 3600',
                'Urgency: high',
                'Content-Length: 0',
                'Authorization: vapid t=' . self::token(self::origin($endpoint)) . ', k=' . self::publicKey(),
            ],
        ]);
        curl_exec($curl);
        $status = (int) curl_getinfo($curl, CURLINFO_HTTP_CODE);
        curl_close($curl);

        return $status >= 200 && $status < 300;
    }

    /** Notify everyone in a conversation except the sender. */
    public static function notifyConversation(PDO $pdo, string $conversationId, string $senderId): void
    {
        $st = $pdo->prepare(
            'select s.endpoint
             from push_subscriptions s
             join members m on m.user_id = s.user_id
             where m.conversation_id = :conv and s.user_id <> :sender
               and (m.muted = false or (m.muted_until is not null and m.muted_until <= now()))
             limit 10'
        );
        $st->execute([':conv' => $conversationId, ':sender' => $senderId]);

        foreach ($st->fetchAll() as $row) {
            try {
                self::send($row);
            } catch (Throwable $e) {
                error_log('yovia: push failed: ' . $e->getMessage());
            }
        }
    }

    private static function origin(string $endpoint): string
    {
        $parts = parse_url($endpoint);
        return ($parts['scheme'] ?? 'https') . '://' . ($parts['host'] ?? '');
    }

    /** A short-lived ES256 JWT signed with the VAPID private key. */
    private static function token(string $audience): string
    {
        $header = self::b64(json_encode(['typ' => 'JWT', 'alg' => 'ES256'], JSON_THROW_ON_ERROR));
        $claims = self::b64(json_encode([
            'aud' => $audience,
            'exp' => time() + 12 * 3600,
            'sub' => Config::get('VAPID_SUBJECT', 'mailto:admin@example.com'),
        ], JSON_THROW_ON_ERROR));

        $pem = str_replace('\n', "\n", self::keys()['private']);
        $key = openssl_pkey_get_private($pem);
        if ($key === false) {
            throw new RuntimeException('VAPID_PRIVATE_KEY is not a usable private key');
        }
        if (!openssl_sign($header . '.' . $claims, $der, $key, OPENSSL_ALGO_SHA256)) {
            throw new RuntimeException('could not sign the VAPID token');
        }

        return $header . '.' . $claims . '.' . self::b64(self::derToRaw($der));
    }

    /** openssl gives a DER signature; JWT wants the raw 32+32 byte pair. */
    private static function derToRaw(string $der): string
    {
        $offset = 0;
        if (($der[$offset++] ?? '') !== "\x30") {
            throw new RuntimeException('unexpected signature encoding');
        }
        $length = ord($der[$offset++]);
        if ($length & 0x80) {
            $offset += $length & 0x7f;
        }

        $raw = '';
        for ($i = 0; $i < 2; $i++) {
            if (($der[$offset++] ?? '') !== "\x02") {
                throw new RuntimeException('unexpected signature encoding');
            }
            $size = ord($der[$offset++]);
            $value = substr($der, $offset, $size);
            $offset += $size;
            $raw .= str_pad(ltrim($value, "\x00"), 32, "\x00", STR_PAD_LEFT);
        }
        return $raw;
    }

    private static function b64(string $raw): string
    {
        return rtrim(strtr(base64_encode($raw), '+/', '-_'), '=');
    }
}
