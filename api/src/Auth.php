<?php
declare(strict_types=1);

/** Who is asking: the bearer token, the profile row, and phone normalising. */
final class Auth
{
    private static ?array $user = null;
    private static ?string $sid = null;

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
        // Tokens minted from now on name their device session, so revoking a device
        // takes effect on its very next request. Older tokens have no session id.
        $sid = isset($claims['sid']) ? (string) $claims['sid'] : '';
        if ($sid !== '') {
            if (!self::sessionAlive($sid)) {
                Http::error(401, 'unauthorized', 'الجلسة دي اتقفلت من الأجهزة المرتبطة، سجل دخول تاني');
            }
            self::$sid = $sid;
        }
        $id = (string) $claims['sub'];
        $row = Db::asUser($id, function (PDO $pdo) use ($id): ?array {
            $st = $pdo->prepare('select id, phone, display_name, username, avatar_path, is_assistant,
                                        last_seen_at, read_receipts, last_seen_visible, created_at,
                                        deleted_at,
                                        (phone_verified_at is not null) as phone_verified
                                 from profiles where id = :id');
            $st->execute([':id' => $id]);
            $row = $st->fetch();
            return $row === false ? null : $row;
        });
        if ($row === null) {
            Http::error(401, 'unauthorized', 'الحساب مش موجود');
        }
        if ($row['deleted_at'] !== null) {
            Http::error(401, 'account_deleted', 'الحساب ده محذوف. تقدر ترجعه من سلة المحذوفات خلال 30 يوم');
        }
        // Last seen is only kept while the person allows it, and at most once a
        // minute so a busy client does not write on every request.
        if (!empty($row['last_seen_visible'])) {
            Db::asUser($id, function (PDO $pdo) use ($id): void {
                $up = $pdo->prepare("update profiles set last_seen_at = now()
                                     where id = :id
                                       and (last_seen_at is null or last_seen_at < now() - interval '1 minute')");
                $up->execute([':id' => $id]);
            });
        }
        return self::$user = $row;
    }

    public static function tokenFor(string $userId): string
    {
        $days = (int) Config::get('TOKEN_DAYS', '30');
        $claims = ['sub' => $userId, 'iat' => time(), 'exp' => time() + 86400 * max(1, $days)];
        $sid = self::startSession($userId);
        if ($sid !== null) {
            $claims['sid'] = $sid;
        }
        return Jwt::encode($claims);
    }

    /** A token bound to an existing device session (used when a new browser links). */
    public static function tokenForSession(string $userId, string $sid): string
    {
        $days = (int) Config::get('TOKEN_DAYS', '30');
        return Jwt::encode([
            'sub' => $userId,
            'sid' => $sid,
            'iat' => time(),
            'exp' => time() + 86400 * max(1, $days),
        ]);
    }

    public static function currentSessionId(): ?string
    {
        return self::$sid;
    }

    /** Records this sign-in as a device. A failure here must never block a login. */
    public static function startSession(string $userId): ?string
    {
        [$agent, $ip] = self::clientInfo();
        try {
            return Db::asOwner(function (PDO $pdo) use ($userId, $agent, $ip): string {
                $st = $pdo->prepare('insert into sessions (user_id, user_agent, ip) values (:u, :a, :i) returning id');
                $st->execute([':u' => $userId, ':a' => $agent, ':i' => $ip]);
                return (string) $st->fetchColumn();
            });
        } catch (Throwable $e) {
            return null;
        }
    }

    /** @return array{0:string,1:string} user agent and client address */
    public static function clientInfo(): array
    {
        $agent = (string) ($_SERVER['HTTP_USER_AGENT'] ?? '');
        $ip = (string) ($_SERVER['HTTP_X_FORWARDED_FOR'] ?? ($_SERVER['REMOTE_ADDR'] ?? ''));
        if (str_contains($ip, ',')) {
            $ip = trim(explode(',', $ip)[0]);
        }
        return [mb_substr($agent, 0, 300), mb_substr($ip, 0, 60)];
    }

    private static function sessionAlive(string $sid): bool
    {
        try {
            return Db::asOwner(function (PDO $pdo) use ($sid): bool {
                $st = $pdo->prepare('select 1 from sessions where id = :id and revoked_at is null');
                $st->execute([':id' => $sid]);
                if ($st->fetchColumn() === false) {
                    return false;
                }
                $up = $pdo->prepare("update sessions set last_seen_at = now()
                                     where id = :id and last_seen_at < now() - interval '1 minute'");
                $up->execute([':id' => $sid]);
                return true;
            });
        } catch (Throwable $e) {
            return true;   // never lock someone out because the session table hiccuped
        }
    }

    /** Keeps a single leading + and digits only. */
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
