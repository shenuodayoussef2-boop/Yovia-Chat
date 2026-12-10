<?php
declare(strict_types=1);

/**
 * The exact set of old messages an admin reviewed, and the token that proves it.
 *
 * Nothing here touches the database: it turns a list of rows into a digest, and a
 * digest plus the group's current membership into a signed confirmation. A share can
 * therefore only land on the set the admin actually saw, for the member it was shown
 * for, while that member's place in the group is unchanged.
 */
final class HistoryScope
{
    /** How long a preview stays confirmable. */
    public const PREVIEW_SECONDS = 600;

    /**
     * Sharing old history is held for real accounts. Until it is reviewed, only the
     * synthetic test accounts can reach it; everyone else gets a plain 404.
     */
    private const TEST_PHONES = ['+20100000051', '+20100000052', '+20100000053'];

    public static function allowed(array $me): bool
    {
        if (Config::get('SHARE_HISTORY') === '1') {
            return true;
        }
        return in_array((string) ($me['phone'] ?? ''), self::TEST_PHONES, true);
    }

    /** One digest for the reviewed rows: adding, removing or changing any of them moves it. */
    public static function digest(array $rows): string
    {
        $parts = [];
        foreach ($rows as $row) {
            $parts[] = $row['id'] . '|' . $row['created_at'] . '|' . strlen((string) $row['body']) . '|' . md5((string) $row['body']);
        }
        sort($parts, SORT_STRING);
        return hash('sha256', implode("\n", $parts));
    }

    /** Who is in the group right now, and where the recipient's cutoff sits. */
    public static function membershipDigest(array $members, string $userId): string
    {
        $parts = [];
        $cutoff = '';
        foreach ($members as $member) {
            $parts[] = $member['user_id'] . '|' . $member['role'] . '|' . (string) $member['joined_at']
                . '|' . (string) ($member['deleted_at'] ?? '');
            if ($member['user_id'] === $userId) {
                $cutoff = (string) $member['history_from'];
            }
        }
        sort($parts, SORT_STRING);
        return hash('sha256', implode("\n", $parts) . "\n#" . $cutoff);
    }

    public static function token(array $scope, int $seconds = self::PREVIEW_SECONDS): string
    {
        $scope['exp'] = time() + $seconds;
        $payload = self::b64(json_encode(self::canonical($scope), JSON_THROW_ON_ERROR));
        return $payload . '.' . self::b64(hash_hmac('sha256', 'share|' . $payload, self::key(), true));
    }

    /** The scope a token was minted for, or null when it is not ours. */
    public static function read(string $token): ?array
    {
        $parts = explode('.', $token);
        if (count($parts) !== 2) {
            return null;
        }
        [$payload, $signature] = $parts;
        $expected = self::b64(hash_hmac('sha256', 'share|' . $payload, self::key(), true));
        if (!hash_equals($expected, $signature)) {
            return null;
        }
        $raw = self::unb64($payload);
        if ($raw === null) {
            return null;
        }
        $data = json_decode($raw, true);
        return is_array($data) ? $data : null;
    }

    /** 'ok', 'expired', 'changed' or 'invalid'. */
    public static function check(string $token, array $scope): string
    {
        $data = self::read($token);
        if ($data === null) {
            return 'invalid';
        }
        $expiry = (int) ($data['exp'] ?? 0);
        unset($data['exp']);
        if ($expiry < time()) {
            return 'expired';
        }
        return hash_equals(
            json_encode(self::canonical($scope), JSON_THROW_ON_ERROR),
            json_encode(self::canonical($data), JSON_THROW_ON_ERROR)
        ) ? 'ok' : 'changed';
    }

    private static function canonical(array $data): array
    {
        ksort($data);
        return $data;
    }

    private static function key(): string
    {
        return hash_hmac('sha256', 'history-scope-v1', Config::need('APP_JWT_SECRET'), true);
    }

    private static function b64(string $raw): string
    {
        return rtrim(strtr(base64_encode($raw), '+/', '-_'), '=');
    }

    private static function unb64(string $encoded): ?string
    {
        $raw = base64_decode(strtr($encoded, '-_', '+/'), true);
        return $raw === false ? null : $raw;
    }
}
