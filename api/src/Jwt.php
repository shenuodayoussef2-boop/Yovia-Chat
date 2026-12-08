<?php
declare(strict_types=1);

/** Small HS256 JWT: no library, no composer. */
final class Jwt
{
    public static function encode(array $claims): string
    {
        $secret = Config::need('APP_JWT_SECRET');
        $header = self::b64(json_encode(['alg' => 'HS256', 'typ' => 'JWT'], JSON_THROW_ON_ERROR));
        $payload = self::b64(json_encode($claims, JSON_THROW_ON_ERROR));
        $signature = self::b64(hash_hmac('sha256', $header . '.' . $payload, $secret, true));
        return $header . '.' . $payload . '.' . $signature;
    }

    /** @throws RuntimeException when the token is malformed, forged or expired */
    public static function decode(string $token): array
    {
        $parts = explode('.', $token);
        if (count($parts) !== 3) {
            throw new RuntimeException('malformed token');
        }
        [$header, $payload, $signature] = $parts;
        $expected = self::b64(hash_hmac('sha256', $header . '.' . $payload, Config::need('APP_JWT_SECRET'), true));
        if (!hash_equals($expected, $signature)) {
            throw new RuntimeException('bad signature');
        }
        $claims = json_decode(self::unb64($payload), true, 512, JSON_THROW_ON_ERROR);
        if (!is_array($claims) || empty($claims['sub'])) {
            throw new RuntimeException('bad claims');
        }
        if (isset($claims['exp']) && time() >= (int) $claims['exp']) {
            throw new RuntimeException('expired');
        }
        return $claims;
    }

    private static function b64(string $raw): string
    {
        return rtrim(strtr(base64_encode($raw), '+/', '-_'), '=');
    }

    private static function unb64(string $encoded): string
    {
        $padded = strtr($encoded, '-_', '+/') . str_repeat('=', (4 - strlen($encoded) % 4) % 4);
        $decoded = base64_decode($padded, true);
        if ($decoded === false) {
            throw new RuntimeException('bad payload');
        }
        return $decoded;
    }
}
