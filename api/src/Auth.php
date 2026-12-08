<?php
declare(strict_types=1);

/** Who is asking: the bearer token, the profile row, and phone normalising. */
final class Auth
{
    private static ?array $user = null;

    /** The signed-in profile, or a 401. */
    public static function user(): array
    {
        if (self::$user !== null) {
            return self::$user;
        }
        $header = $_SERVER['HTTP_AUTHORIZATION'] ?? $_SERVER['REDIRECT_HTTP_AUTHORIZATION'] ?? '';
        if (!preg_match('/^Bearer\s+(.+)$/i', trim($header), $match)) {
            Http::error(401, 'unauthorized', 'محتاج تسجل دخول الأول');
        }
        try {
            $claims = Jwt::decode(trim($match[1]));
        } catch (Throwable $e) {
            Http::error(401, 'unauthorized', 'الجلسة انتهت، سجل دخول تاني');
        }
        $id = (string) $claims['sub'];
        $row = Db::asUser($id, function (PDO $pdo) use ($id): ?array {
            $st = $pdo->prepare('select id, phone, display_name, avatar_path, is_assistant, last_seen_at, created_at
                                 from profiles where id = :id');
            $st->execute([':id' => $id]);
            $row = $st->fetch();
            return $row === false ? null : $row;
        });
        if ($row === null) {
            Http::error(401, 'unauthorized', 'الحساب مش موجود');
        }
        return self::$user = $row;
    }

    public static function tokenFor(string $userId): string
    {
        $days = (int) Config::get('TOKEN_DAYS', '30');
        return Jwt::encode(['sub' => $userId, 'iat' => time(), 'exp' => time() + 86400 * max(1, $days)]);
    }

    /** +201229010082 style: keep a single leading +, digits only. */
    public static function normalizePhone(string $raw): string
    {
        $phone = preg_replace('/[^0-9+]/', '', $raw) ?? '';
        if (str_starts_with($phone, '00')) {
            $phone = '+' . substr($phone, 2);
        }
        if (!str_starts_with($phone, '+')) {
            $phone = '+' . $phone;
        }
        return $phone;
    }
}
