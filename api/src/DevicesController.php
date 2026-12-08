<?php
declare(strict_types=1);

/**
 * Linked devices: the list of signed-in devices, revoking one, and the
 * one-time codes a new browser shows so an already signed-in phone can
 * approve it (WhatsApp Web style).
 */
final class DevicesController
{
    /** No 0/O/1/I look-alikes: the code is read off a screen and typed by hand. */
    private const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

    /** Registers this browser as a device when its token predates sessions. */
    public static function session(): never
    {
        $me = Auth::user();
        $sid = Auth::currentSessionId();
        if ($sid !== null) {
            Http::json(['token' => null, 'device' => self::one($sid, (string) $me['id'])]);
        }

        $new = Auth::startSession((string) $me['id']);
        if ($new === null) {
            Http::error(500, 'db_error', 'مش قادر أسجل الجهاز ده دلوقتي');
        }
        Http::json([
            'token' => Auth::tokenForSession((string) $me['id'], $new),
            'device' => self::one($new, (string) $me['id']),
        ]);
    }

    public static function index(): never
    {
        $me = Auth::user();
        $sid = Auth::currentSessionId();
        $rows = Db::asOwner(function (PDO $pdo) use ($me): array {
            $st = $pdo->prepare(
                'select id, user_agent, ip, created_at, last_seen_at
                 from sessions
                 where user_id = :u and revoked_at is null
                 order by last_seen_at desc
                 limit 50'
            );
            $st->execute([':u' => $me['id']]);
            return $st->fetchAll();
        });

        foreach ($rows as &$row) {
            $row['current'] = ($sid !== null && $row['id'] === $sid);
            $row['label'] = self::label((string) $row['user_agent']);
        }
        unset($row);

        Http::json(['devices' => $rows]);
    }

    public static function revoke(string $id): never
    {
        $me = Auth::user();
        $sid = Auth::currentSessionId();
        $done = Db::asOwner(function (PDO $pdo) use ($me, $id): bool {
            $st = $pdo->prepare('update sessions set revoked_at = now()
                                 where id = :id and user_id = :u and revoked_at is null');
            $st->execute([':id' => $id, ':u' => $me['id']]);
            return $st->rowCount() > 0;
        });
        if (!$done) {
            Http::error(404, 'not_found', 'الجهاز ده مش موجود أو اتقفل خلاص');
        }
        Http::json(['ok' => true, 'current' => ($sid !== null && $sid === $id)]);
    }

    /** A browser with no session asks for a code to show. */
    public static function linkStart(): never
    {
        [$agent, $ip] = Auth::clientInfo();
        $code = self::newCode();
        Db::asOwner(function (PDO $pdo) use ($code, $agent, $ip): void {
            $st = $pdo->prepare('insert into link_codes (code, user_agent, ip) values (:c, :a, :i)');
            $st->execute([':c' => $code, ':a' => $agent, ':i' => $ip]);
        });
        Http::json(['code' => $code, 'expires_in' => 120], 201);
    }

    /** The waiting browser polls its code; the token is handed over exactly once. */
    public static function linkStatus(string $code): never
    {
        $row = Db::asOwner(function (PDO $pdo) use ($code): ?array {
            $st = $pdo->prepare('select code, user_id, session_id, expires_at, approved_at, used_at
                                 from link_codes where code = :c');
            $st->execute([':c' => strtoupper($code)]);
            $found = $st->fetch();
            return $found === false ? null : $found;
        });

        if ($row === null) {
            Http::error(404, 'not_found', 'الكود ده مش موجود');
        }
        if ($row['used_at'] !== null) {
            Http::json(['status' => 'used']);
        }
        if ($row['approved_at'] === null) {
            Http::json(['status' => (strtotime((string) $row['expires_at']) < time()) ? 'expired' : 'pending']);
        }

        Db::asOwner(function (PDO $pdo) use ($code): void {
            $st = $pdo->prepare('update link_codes set used_at = now() where code = :c and used_at is null');
            $st->execute([':c' => strtoupper($code)]);
        });

        Http::json([
            'status' => 'approved',
            'token' => Auth::tokenForSession((string) $row['user_id'], (string) $row['session_id']),
        ]);
    }

    /** The signed-in phone approves the code shown on the other device. */
    public static function linkApprove(): never
    {
        $me = Auth::user();
        $body = Http::body();
        $code = strtoupper(trim((string) ($body['code'] ?? '')));
        if ($code === '') {
            Http::error(422, 'bad_code', 'اكتب الكود اللي ظاهر على الجهاز التاني');
        }

        $result = Db::asOwner(function (PDO $pdo) use ($me, $code): string {
            $st = $pdo->prepare('select code, user_agent, ip, expires_at, approved_at
                                 from link_codes where code = :c for update');
            $st->execute([':c' => $code]);
            $row = $st->fetch();
            if ($row === false) {
                return 'not_found';
            }
            if ($row['approved_at'] !== null) {
                return 'already';
            }
            if (strtotime((string) $row['expires_at']) < time()) {
                return 'expired';
            }

            $ins = $pdo->prepare('insert into sessions (user_id, user_agent, ip) values (:u, :a, :i) returning id');
            $ins->execute([
                ':u' => $me['id'],
                ':a' => (string) $row['user_agent'],
                ':i' => (string) $row['ip'],
            ]);
            $sid = (string) $ins->fetchColumn();

            $up = $pdo->prepare('update link_codes set user_id = :u, session_id = :s, approved_at = now() where code = :c');
            $up->execute([':u' => $me['id'], ':s' => $sid, ':c' => $code]);
            return 'ok';
        });

        if ($result === 'not_found') {
            Http::error(404, 'not_found', 'الكود ده مش موجود، اتأكد منه تاني');
        }
        if ($result === 'expired') {
            Http::error(410, 'expired', 'الكود ده انتهت صلاحيته، اعمل كود جديد على الجهاز التاني');
        }
        if ($result === 'already') {
            Http::error(409, 'already', 'الكود ده اتستخدم خلاص');
        }

        Http::json(['ok' => true]);
    }

    private static function newCode(): string
    {
        $length = strlen(self::ALPHABET);
        do {
            $code = '';
            for ($i = 0; $i < 8; $i++) {
                $code .= self::ALPHABET[random_int(0, $length - 1)];
            }
            $taken = Db::asOwner(function (PDO $pdo) use ($code): bool {
                $st = $pdo->prepare('select 1 from link_codes where code = :c');
                $st->execute([':c' => $code]);
                return $st->fetchColumn() !== false;
            });
        } while ($taken);
        return $code;
    }

    private static function one(string $sid, string $userId): array
    {
        return Db::asOwner(function (PDO $pdo) use ($sid, $userId): array {
            $st = $pdo->prepare('select id, user_agent, ip, created_at, last_seen_at
                                 from sessions where id = :id and user_id = :u');
            $st->execute([':id' => $sid, ':u' => $userId]);
            $row = $st->fetch();
            if ($row === false) {
                return [];
            }
            $row['current'] = true;
            $row['label'] = self::label((string) $row['user_agent']);
            return $row;
        });
    }

    /** A user agent turned into something a person can recognise. */
    private static function label(string $agent): string
    {
        $a = strtolower($agent);
        if (str_contains($a, 'iphone')) { $device = 'آيفون'; }
        elseif (str_contains($a, 'ipad')) { $device = 'آيباد'; }
        elseif (str_contains($a, 'android')) { $device = 'أندرويد'; }
        elseif (str_contains($a, 'mac os') || str_contains($a, 'macintosh')) { $device = 'ماك'; }
        elseif (str_contains($a, 'windows')) { $device = 'ويندوز'; }
        elseif (str_contains($a, 'linux')) { $device = 'لينكس'; }
        else { $device = 'جهاز'; }

        if (str_contains($a, 'edg/')) { $browser = 'Edge'; }
        elseif (str_contains($a, 'chrome') || str_contains($a, 'crios')) { $browser = 'Chrome'; }
        elseif (str_contains($a, 'firefox') || str_contains($a, 'fxios')) { $browser = 'Firefox'; }
        elseif (str_contains($a, 'safari')) { $browser = 'Safari'; }
        else { $browser = 'متصفح'; }

        return $device . ' · ' . $browser;
    }
}
