<?php
declare(strict_types=1);

/** Sign-up, sign-in, and the profile of the signed-in user. */
final class AuthController
{
    public static function register(): never
    {
        $body = Http::body();
        $phone = Auth::normalizePhone(Http::requireString($body, 'phone', 20));
        $password = (string) ($body['password'] ?? '');
        $name = Http::requireString($body, 'display_name', 60);

        if (strlen(preg_replace('/[^0-9]/', '', $phone) ?? '') < 8) {
            Http::error(422, 'bad_phone', 'اكتب رقم موبايل صح');
        }
        if (strlen($password) < 6) {
            Http::error(422, 'weak_password', 'الباسورد لازم 6 حروف على الأقل');
        }

        $userId = self::uuid();
        $hash = password_hash($password, PASSWORD_DEFAULT);

        Db::asOwner(function (PDO $pdo) use ($userId, $phone, $name, $hash): void {
            $check = $pdo->prepare('select 1 from profiles where phone = :phone');
            $check->execute([':phone' => $phone]);
            if ($check->fetchColumn() !== false) {
                Http::error(409, 'phone_taken', 'الرقم ده متسجل قبل كده، جرب تسجل دخول');
            }
            $st = $pdo->prepare('insert into profiles (id, phone, display_name) values (:id, :phone, :name)');
            $st->execute([':id' => $userId, ':phone' => $phone, ':name' => $name]);
            $st = $pdo->prepare('insert into auth_credentials (user_id, password_hash) values (:id, :hash)');
            $st->execute([':id' => $userId, ':hash' => $hash]);
        });

        // Every new account starts with the direct chat with Yovia already open.
        try {
            Db::asUser($userId, function (PDO $pdo): void {
                $st = $pdo->prepare('select public.start_direct(:yovia)');
                $st->execute([':yovia' => Assistant::id()]);
            });
        } catch (Throwable $e) {
            error_log('yovia: could not seed assistant chat: ' . $e->getMessage());
        }

        $profile = self::profile($userId);
        Http::json(['token' => Auth::tokenFor($userId), 'user' => $profile], 201);
    }

    public static function login(): never
    {
        $body = Http::body();
        $phone = Auth::normalizePhone(Http::requireString($body, 'phone', 20));
        $password = (string) ($body['password'] ?? '');

        $row = Db::asOwner(function (PDO $pdo) use ($phone): ?array {
            $st = $pdo->prepare(
                'select p.id, c.password_hash from profiles p
                 join auth_credentials c on c.user_id = p.id
                 where p.phone = :phone'
            );
            $st->execute([':phone' => $phone]);
            $row = $st->fetch();
            return $row === false ? null : $row;
        });

        if ($row === null || !password_verify($password, (string) $row['password_hash'])) {
            Http::error(401, 'bad_login', 'الرقم أو الباسورد غلط');
        }

        Db::asUser((string) $row['id'], function (PDO $pdo) use ($row): void {
            $st = $pdo->prepare('update profiles set last_seen_at = now() where id = :id');
            $st->execute([':id' => $row['id']]);
        });

        Http::json(['token' => Auth::tokenFor((string) $row['id']), 'user' => self::profile((string) $row['id'])]);
    }

    public static function me(): never
    {
        Http::json(['user' => Auth::user()]);
    }

    public static function update(): never
    {
        $me = Auth::user();
        $body = Http::body();
        $name = isset($body['display_name']) ? trim((string) $body['display_name']) : null;
        $avatar = array_key_exists('avatar_path', $body) ? (string) $body['avatar_path'] : null;

        if ($name !== null && ($name === '' || mb_strlen($name) > 60)) {
            Http::error(422, 'bad_name', 'الاسم لازم يكون من 1 لـ 60 حرف');
        }
        if ($avatar !== null && $avatar !== '' && !str_starts_with($avatar, $me['id'] . '/')) {
            Http::error(422, 'bad_path', 'مسار الصورة لازم يبدأ بمعرفك');
        }

        $user = Db::asUser($me['id'], function (PDO $pdo) use ($me, $name, $avatar): array {
            $st = $pdo->prepare(
                'update profiles
                 set display_name = coalesce(:name, display_name),
                     avatar_path  = case when :has_avatar then :avatar else avatar_path end,
                     last_seen_at = now()
                 where id = :id
                 returning id, phone, display_name, avatar_path, is_assistant, last_seen_at, created_at'
            );
            $st->execute([
                ':name' => $name,
                ':has_avatar' => $avatar !== null,
                ':avatar' => $avatar === '' ? null : $avatar,
                ':id' => $me['id'],
            ]);
            return $st->fetch() ?: $me;
        });

        Http::json(['user' => $user]);
    }

    private static function profile(string $userId): array
    {
        return Db::asUser($userId, function (PDO $pdo) use ($userId): array {
            $st = $pdo->prepare(
                'select id, phone, display_name, avatar_path, is_assistant, last_seen_at, created_at
                 from profiles where id = :id'
            );
            $st->execute([':id' => $userId]);
            return $st->fetch() ?: [];
        });
    }

    private static function uuid(): string
    {
        $bytes = random_bytes(16);
        $bytes[6] = chr((ord($bytes[6]) & 0x0f) | 0x40);
        $bytes[8] = chr((ord($bytes[8]) & 0x3f) | 0x80);
        return vsprintf('%s%s-%s-%s-%s-%s%s%s', str_split(bin2hex($bytes), 4));
    }
}
