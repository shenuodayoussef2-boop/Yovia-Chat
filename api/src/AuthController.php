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
        $username = self::cleanUsername((string) ($body['username'] ?? ''));

        if (strlen(preg_replace('/[^0-9]/', '', $phone) ?? '') < 8) {
            Http::error(422, 'bad_phone', 'اكتب رقم موبايل صح');
        }
        if (strlen($password) < 8) {
            Http::error(422, 'weak_password', 'الباسورد لازم 8 حروف على الأقل');
        }

        $userId = self::uuid();
        $hash = password_hash($password, PASSWORD_DEFAULT);

        Db::asOwner(function (PDO $pdo) use ($userId, $phone, $name, $hash, $username): void {
            $check = $pdo->prepare('select 1 from profiles where phone = :phone');
            $check->execute([':phone' => $phone]);
            if ($check->fetchColumn() !== false) {
                Http::error(409, 'phone_taken', 'الرقم ده متسجل قبل كده، جرب تسجل دخول');
            }
            $handle = $username;
            if ($handle === null) {
                $handle = self::freeUsername($pdo, 'user' . substr(preg_replace('/[^0-9]/', '', $phone) ?? '', -6));
            } else {
                self::assertUsernameFree($pdo, $handle, null);
            }
            $st = $pdo->prepare('insert into profiles (id, phone, display_name, username) values (:id, :phone, :name, :username)');
            $st->execute([':id' => $userId, ':phone' => $phone, ':name' => $name, ':username' => $handle]);
            $st = $pdo->prepare('insert into auth_credentials (user_id, password_hash) values (:id, :hash)');
            $st->execute([':id' => $userId, ':hash' => $hash]);
        });

        // People come first: no assistant chat is seeded. Yovia is an ordinary
        // official account people can find by its username.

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
                 left join auth_credentials c on c.user_id = p.id
                 where p.phone = :phone'
            );
            $st->execute([':phone' => $phone]);
            $row = $st->fetch();
            return $row === false ? null : $row;
        });

        if ($row === null) {
            // Distinct code so the app can send him to "حساب جديد" instead of
            // leaving him stuck on a wrong-password message.
            Http::error(401, 'no_account', 'مفيش حساب بالرقم ده، اضغط حساب جديد');
        }
        // An account from before passwords existed: let it set one, once.
        if ($row['password_hash'] === null) {
            Http::error(401, 'no_password', 'الحساب ده محتاج تعمل باسورد الأول');
        }
        if (!password_verify($password, (string) $row['password_hash'])) {
            Http::error(401, 'bad_login', 'الرقم أو الباسورد غلط');
        }

        Db::asUser((string) $row['id'], function (PDO $pdo) use ($row): void {
            $st = $pdo->prepare('update profiles set last_seen_at = now() where id = :id');
            $st->execute([':id' => $row['id']]);
        });

        Http::json(['token' => Auth::tokenFor((string) $row['id']), 'user' => self::profile((string) $row['id'])]);
    }

    /**
     * First password for an account that has none (accounts created before
     * passwords existed). Never overwrites an existing password.
     */
    public static function setPassword(): never
    {
        $body = Http::body();
        $phone = Auth::normalizePhone(Http::requireString($body, 'phone', 20));
        $password = (string) ($body['password'] ?? '');
        if (strlen($password) < 8) {
            Http::error(422, 'weak_password', 'الباسورد لازم 8 حروف على الأقل');
        }

        $hash = password_hash($password, PASSWORD_DEFAULT);

        $result = Db::asOwner(function (PDO $pdo) use ($phone, $hash): string {
            $st = $pdo->prepare('select id from profiles where phone = :phone');
            $st->execute([':phone' => $phone]);
            $id = $st->fetchColumn();
            if ($id === false) {
                return 'no_account';
            }
            $check = $pdo->prepare('select 1 from auth_credentials where user_id = :id');
            $check->execute([':id' => $id]);
            if ($check->fetchColumn() !== false) {
                return 'has_password';
            }
            $st = $pdo->prepare('insert into auth_credentials (user_id, password_hash) values (:id, :hash)');
            $st->execute([':id' => $id, ':hash' => $hash]);
            return (string) $id;
        });

        if ($result === 'no_account') {
            Http::error(404, 'no_account', 'مفيش حساب بالرقم ده، اعمل حساب جديد');
        }
        if ($result === 'has_password') {
            Http::error(409, 'has_password', 'الحساب ده فيه باسورد بالفعل، سجل دخول بيه');
        }

        Http::json(['token' => Auth::tokenFor($result), 'user' => self::profile($result)], 201);
    }

    /** Change the password of the signed-in account. The current password must match first. */
    public static function changePassword(): never
    {
        $me = Auth::user();
        $body = Http::body();
        $current = (string) ($body['current_password'] ?? '');
        $next = (string) ($body['new_password'] ?? '');

        if ($current === '') {
            Http::error(422, 'bad_current', 'اكتب الباسورد الحالي');
        }
        if (strlen($next) < 8) {
            Http::error(422, 'weak_password', 'الباسورد الجديد لازم 8 حروف على الأقل');
        }

        // The credential table is not reachable from the authenticated role (RLS), so this
        // runs as the owner after the token already proved who is asking.
        $result = Db::asOwner(function (PDO $pdo) use ($me, $current, $next): string {
            $st = $pdo->prepare('select password_hash from auth_credentials where user_id = :id');
            $st->execute([':id' => $me['id']]);
            $hash = $st->fetchColumn();
            if ($hash === false || $hash === null) {
                return 'no_password';
            }
            if (!password_verify($current, (string) $hash)) {
                return 'bad_current';
            }
            $new = password_hash($next, PASSWORD_DEFAULT);
            $up = $pdo->prepare('update auth_credentials set password_hash = :hash, updated_at = now() where user_id = :id');
            $up->execute([':hash' => $new, ':id' => $me['id']]);
            return 'ok';
        });

        if ($result === 'no_password') {
            Http::error(409, 'no_password', 'الحساب ده لسه مفيش فيه باسورد، حدده الأول');
        }
        if ($result === 'bad_current') {
            Http::error(401, 'bad_current', 'الباسورد الحالي غلط');
        }

        Http::json(['ok' => true]);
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
        $username = array_key_exists('username', $body) ? self::cleanUsername((string) $body['username']) : null;
        $readReceipts = array_key_exists('read_receipts', $body) ? (bool) $body['read_receipts'] : null;
        $lastSeenVisible = array_key_exists('last_seen_visible', $body) ? (bool) $body['last_seen_visible'] : null;
        if ($username === '') {
            Http::error(422, 'bad_username', 'اكتب اسم المستخدم');
        }

        if ($name !== null && ($name === '' || mb_strlen($name) > 60)) {
            Http::error(422, 'bad_name', 'الاسم لازم يكون من 1 لـ 60 حرف');
        }
        if ($avatar !== null && $avatar !== '' && !str_starts_with($avatar, $me['id'] . '/')) {
            Http::error(422, 'bad_path', 'مسار الصورة لازم يبدأ بمعرفك');
        }

        $user = Db::asUser($me['id'], function (PDO $pdo) use ($me, $name, $avatar, $username, $readReceipts, $lastSeenVisible): array {
            if ($username !== null) {
                self::assertUsernameFree($pdo, $username, (string) $me['id']);
            }
            $sets = ['last_seen_at = now()'];
            $params = [':id' => $me['id']];
            if ($name !== null) {
                $sets[] = 'display_name = :name';
                $params[':name'] = $name;
            }
            if ($avatar !== null) {
                $sets[] = 'avatar_path = :avatar';
                $params[':avatar'] = $avatar === '' ? null : $avatar;
            }
            if ($username !== null) {
                $sets[] = 'username = :username';
                $params[':username'] = $username;
            }
            if ($readReceipts !== null) {
                $sets[] = 'read_receipts = :read_receipts';
                $params[':read_receipts'] = $readReceipts ? 'true' : 'false';
            }
            if ($lastSeenVisible !== null) {
                $sets[] = 'last_seen_visible = :last_seen_visible';
                $params[':last_seen_visible'] = $lastSeenVisible ? 'true' : 'false';
            }
            $sql = 'update profiles set ' . implode(', ', $sets) . '
                    where id = :id
                    returning id, phone, display_name, username, avatar_path, is_assistant, last_seen_at,
                              read_receipts, last_seen_visible, created_at';
            $st = $pdo->prepare($sql);
            $st->execute($params);
            return $st->fetch() ?: $me;
        });

        Http::json(['user' => $user]);
    }

    private static function profile(string $userId): array
    {
        return Db::asUser($userId, function (PDO $pdo) use ($userId): array {
            $st = $pdo->prepare(
                'select id, phone, display_name, username, avatar_path, is_assistant, last_seen_at,
                        read_receipts, last_seen_visible, created_at
                 from profiles where id = :id'
            );
            $st->execute([':id' => $userId]);
            return $st->fetch() ?: [];
        });
    }

    /** null when empty, the trimmed handle when valid, a 422 otherwise. */
    private static function cleanUsername(string $raw): ?string
    {
        $value = trim($raw);
        $value = ltrim($value, '@');
        if ($value === '') {
            return null;
        }
        if (preg_match('/^[A-Za-z0-9_]{3,20}$/', $value) !== 1) {
            Http::error(422, 'bad_username', 'اسم المستخدم لازم يكون 3-20 حرف انجليزي أو رقم أو _');
        }
        return $value;
    }

    private static function assertUsernameFree(PDO $pdo, string $username, ?string $exceptId): void
    {
        $st = $pdo->prepare('select id from profiles where lower(username) = lower(:u) limit 1');
        $st->execute([':u' => $username]);
        $taken = $st->fetchColumn();
        if ($taken !== false && ($exceptId === null || (string) $taken !== $exceptId)) {
            Http::error(409, 'username_taken', 'اسم المستخدم ده محجوز، جرب غيره');
        }
    }

    /** Adds a number until the handle is free, for accounts created without one. */
    private static function freeUsername(PDO $pdo, string $base): string
    {
        $base = preg_replace('/[^A-Za-z0-9_]/', '', $base) ?: 'user';
        $candidate = substr($base, 0, 20);
        $n = 1;
        while (true) {
            $st = $pdo->prepare('select 1 from profiles where lower(username) = lower(:u)');
            $st->execute([':u' => $candidate]);
            if ($st->fetchColumn() === false) {
                return $candidate;
            }
            $n++;
            $candidate = substr($base, 0, 20 - strlen((string) $n)) . $n;
        }
    }

    private static function uuid(): string
    {
        $bytes = random_bytes(16);
        $bytes[6] = chr((ord($bytes[6]) & 0x0f) | 0x40);
        $bytes[8] = chr((ord($bytes[8]) & 0x3f) | 0x80);
        return vsprintf('%s%s-%s-%s-%s-%s%s%s', str_split(bin2hex($bytes), 4));
    }
}
