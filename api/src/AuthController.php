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
        // Handed to the person once, at sign-up, and never shown again. They are
        // the only free way back into an account: no SMS gateway, no email.
        $codes = self::newRecoveryCodes(8);

        Db::asOwner(function (PDO $pdo) use ($userId, $phone, $name, $hash, $username, $codes): void {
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
            self::storeRecoveryCodes($pdo, $userId, $codes);
        });

        // People come first: no assistant chat is seeded. Yovia is an ordinary
        // official account people can find by its username.

        $profile = self::profile($userId);
        Http::json(['token' => Auth::tokenFor($userId), 'user' => $profile, 'recovery_codes' => $codes], 201);
    }

    public static function login(): never
    {
        $body = Http::body();
        // One field takes either the number or the username. The username is the
        // real identity: a number on its own is only a label until it is proven.
        $identifier = trim((string) ($body['identifier'] ?? $body['phone'] ?? ''));
        $password = (string) ($body['password'] ?? '');

        if ($identifier === '') {
            Http::error(422, 'bad_identifier', 'اكتب رقمك أو اسم المستخدم');
        }

        $found = Db::asOwner(function (PDO $pdo) use ($identifier): array {
            $looksPhone = preg_match('/^\+?[0-9][0-9 ()\-]*$/', $identifier) === 1;
            $sql = $looksPhone
                ? 'select p.id, p.deleted_at, c.password_hash from profiles p
                   left join auth_credentials c on c.user_id = p.id
                   where p.phone = :v'
                : 'select p.id, p.deleted_at, c.password_hash from profiles p
                   left join auth_credentials c on c.user_id = p.id
                   where lower(p.username) = lower(:v)';
            $st = $pdo->prepare($sql);
            $st->execute([':v' => $looksPhone ? Auth::normalizePhone($identifier) : ltrim($identifier, '@')]);
            $row = $st->fetch();
            return ['row' => $row === false ? null : $row, 'phone' => $looksPhone];
        });

        $row = $found['row'];
        if ($row === null) {
            // Distinct code so the app can send him to "حساب جديد" instead of
            // leaving him stuck on a wrong-password message.
            Http::error(401, 'no_account', $found['phone']
                ? 'مفيش حساب بالرقم ده، اضغط حساب جديد'
                : 'مفيش حساب باسم المستخدم ده');
        }
        // A deleted account keeps its 30 days of grace: signing in with the right
        // password offers a restore instead of locking him out for good.
        if ($row['deleted_at'] !== null) {
            Http::error(403, 'account_deleted', 'الحساب ده محذوف. تقدر ترجعه من سلة المحذوفات خلال 30 يوم');
        }
        // An account from before passwords existed: it needs a recovery code, not
        // a typed number, because a number proves nothing on its own.
        if ($row['password_hash'] === null) {
            Http::error(401, 'no_password', 'الحساب ده مفيش فيه باسورد، استخدم كود استرجاع');
        }
        if (!password_verify($password, (string) $row['password_hash'])) {
            Http::error(401, 'bad_login', 'البيانات غلط');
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
        // Knowing a number is not proof of owning it. This used to mint a session
        // for whatever number was typed, which let anyone take an account over.
        // Now only the account itself, already signed in on a device, can set its
        // first password; everyone else needs a recovery code.
        $me = Auth::user();
        $body = Http::body();
        $phone = Auth::normalizePhone(Http::requireString($body, 'phone', 20));
        if (($me['phone'] ?? null) === null || Auth::normalizePhone((string) $me['phone']) !== $phone) {
            Http::error(403, 'phone_unverified', 'الرقم ده مش متأكد إنه بتاعك، استخدم كود استرجاع');
        }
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

        // A number can be changed, but only by the account itself (current
        // password) and it starts out unverified.
        $phone = null;
        if (array_key_exists('phone', $body)) {
            $phone = Auth::normalizePhone(Http::requireString($body, 'phone', 20));
            $current = (string) ($body['current_password'] ?? '');
            $check = Db::asOwner(function (PDO $pdo) use ($me, $phone, $current): string {
                $st = $pdo->prepare('select password_hash from auth_credentials where user_id = :id');
                $st->execute([':id' => $me['id']]);
                $hash = $st->fetchColumn();
                if ($hash === false || $hash === null || !password_verify($current, (string) $hash)) {
                    return 'bad_current';
                }
                $free = $pdo->prepare('select 1 from profiles where phone = :phone and id <> :id');
                $free->execute([':phone' => $phone, ':id' => $me['id']]);
                return $free->fetchColumn() === false ? 'ok' : 'phone_taken';
            });
            if ($check === 'bad_current') {
                Http::error(401, 'bad_current', 'لازم تكتب الباسورد الحالي عشان تغيّر الرقم');
            }
            if ($check === 'phone_taken') {
                Http::error(409, 'phone_taken', 'الرقم ده متسجل لحساب تاني');
            }
        }

        $user = Db::asUser($me['id'], function (PDO $pdo) use ($me, $name, $avatar, $username, $readReceipts, $lastSeenVisible, $phone): array {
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
            if ($phone !== null) {
                $sets[] = 'phone = :phone';
                $params[':phone'] = $phone;
                $sets[] = 'phone_verified_at = null';
            }
            $sql = 'update profiles set ' . implode(', ', $sets) . '
                    where id = :id
                    returning id, phone, display_name, username, avatar_path, is_assistant, last_seen_at,
                              read_receipts, last_seen_visible, created_at,
                              (phone_verified_at is not null) as phone_verified';
            $st = $pdo->prepare($sql);
            $st->execute($params);
            return $st->fetch() ?: $me;
        });

        Http::json(['user' => $user]);
    }

    /** Delete my own account. It sits in the trash for 30 days, then it is gone. */
    public static function deleteAccount(): never
    {
        $me = Auth::user();
        Db::asOwner(function (PDO $pdo) use ($me): void {
            $st = $pdo->prepare('update profiles set deleted_at = now() where id = :id and deleted_at is null');
            $st->execute([':id' => $me['id']]);
        });
        Http::json(['ok' => true, 'trash_days' => 30]);
    }

    /** Undo a deleted account inside its 30 days: the password is the proof. */
    public static function restoreAccount(): never
    {
        $body = Http::body();
        $identifier = trim((string) ($body['identifier'] ?? $body['phone'] ?? ''));
        $password = (string) ($body['password'] ?? '');
        if ($identifier === '') {
            Http::error(422, 'bad_identifier', 'اكتب رقمك أو اسم المستخدم');
        }

        $result = Db::asOwner(function (PDO $pdo) use ($identifier, $password): array {
            $looksPhone = preg_match('/^\+?[0-9][0-9 ()\-]*$/', $identifier) === 1;
            $sql = $looksPhone
                ? 'select p.id, p.deleted_at, c.password_hash from profiles p
                   left join auth_credentials c on c.user_id = p.id where p.phone = :v'
                : 'select p.id, p.deleted_at, c.password_hash from profiles p
                   left join auth_credentials c on c.user_id = p.id where lower(p.username) = lower(:v)';
            $st = $pdo->prepare($sql);
            $st->execute([':v' => $looksPhone ? Auth::normalizePhone($identifier) : ltrim($identifier, '@')]);
            $row = $st->fetch();
            if ($row === false || $row['password_hash'] === null
                || !password_verify($password, (string) $row['password_hash'])) {
                return ['error' => 'bad_login'];
            }
            if ($row['deleted_at'] === null) {
                return ['id' => (string) $row['id'], 'already' => true];
            }
            if (strtotime((string) $row['deleted_at']) < time() - 30 * 86400) {
                return ['error' => 'expired'];
            }
            $up = $pdo->prepare('update profiles set deleted_at = null where id = :id');
            $up->execute([':id' => $row['id']]);
            return ['id' => (string) $row['id']];
        });

        if (isset($result['error'])) {
            if ($result['error'] === 'expired') {
                Http::error(410, 'expired', 'عدت الـ 30 يوم، الحساب اتمسح خلاص');
            }
            Http::error(401, 'bad_login', 'البيانات غلط، جرب تاني');
        }

        Http::json(['token' => Auth::tokenFor($result['id']), 'user' => self::profile($result['id'])]);
    }

    private static function profile(string $userId): array
    {
        return Db::asUser($userId, function (PDO $pdo) use ($userId): array {
            $st = $pdo->prepare(
                'select id, phone, display_name, username, avatar_path, is_assistant, last_seen_at,
                        read_receipts, last_seen_visible, created_at,
                        (phone_verified_at is not null) as phone_verified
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

    /**
     * Back into an account with one of the recovery codes from sign-up. Free and
     * self-contained: nothing has to be sent anywhere, so no SMS or email bill.
     */
    public static function recover(): never
    {
        $body = Http::body();
        $identifier = trim((string) ($body['identifier'] ?? $body['phone'] ?? ''));
        $code = (string) ($body['code'] ?? '');
        $next = (string) ($body['new_password'] ?? '');

        if ($identifier === '') {
            Http::error(422, 'bad_identifier', 'اكتب رقمك أو اسم المستخدم');
        }
        if (preg_replace('/[^A-Za-z0-9]/', '', $code) === '') {
            Http::error(422, 'bad_code', 'اكتب كود الاسترجاع');
        }
        if (strlen($next) < 8) {
            Http::error(422, 'weak_password', 'الباسورد الجديد لازم 8 حروف على الأقل');
        }

        $hash = self::codeHash($code);
        $result = Db::asOwner(function (PDO $pdo) use ($identifier, $hash, $next): array {
            $looksPhone = preg_match('/^\+?[0-9][0-9 ()\-]*$/', $identifier) === 1;
            $sql = $looksPhone
                ? 'select id, recovery_fails, recovery_locked_until from profiles where phone = :v'
                : 'select id, recovery_fails, recovery_locked_until from profiles where lower(username) = lower(:v)';
            $st = $pdo->prepare($sql);
            $st->execute([':v' => $looksPhone ? Auth::normalizePhone($identifier) : ltrim($identifier, '@')]);
            $row = $st->fetch();
            if ($row === false) {
                return ['error' => 'no_account'];
            }
            if ($row['recovery_locked_until'] !== null && strtotime((string) $row['recovery_locked_until']) > time()) {
                return ['error' => 'locked'];
            }
            $find = $pdo->prepare('select id from recovery_codes where user_id = :id and code_hash = :h and used_at is null');
            $find->execute([':id' => $row['id'], ':h' => $hash]);
            $codeId = $find->fetchColumn();
            if ($codeId === false) {
                $fails = ((int) $row['recovery_fails']) + 1;
                $lock = $fails >= 10 ? date('Y-m-d H:i:sP', time() + 900) : null;
                $up = $pdo->prepare('update profiles set recovery_fails = :f, recovery_locked_until = :l where id = :id');
                $up->execute([':f' => $fails, ':l' => $lock, ':id' => $row['id']]);
                return ['error' => 'bad_code'];
            }
            $used = $pdo->prepare('update recovery_codes set used_at = now() where id = :id');
            $used->execute([':id' => $codeId]);
            $reset = $pdo->prepare('update profiles set recovery_fails = 0, recovery_locked_until = null where id = :id');
            $reset->execute([':id' => $row['id']]);
            $save = $pdo->prepare('insert into auth_credentials (user_id, password_hash) values (:id, :h)
                                   on conflict (user_id) do update set password_hash = excluded.password_hash, updated_at = now()');
            $save->execute([':id' => $row['id'], ':h' => password_hash($next, PASSWORD_DEFAULT)]);
            return ['id' => (string) $row['id']];
        });

        if (isset($result['error'])) {
            if ($result['error'] === 'no_account') {
                Http::error(404, 'no_account', 'مفيش حساب بالبيانات دي');
            }
            if ($result['error'] === 'locked') {
                Http::error(429, 'locked', 'حاولت كتير، استنى ربع ساعة وجرب تاني');
            }
            Http::error(401, 'bad_code', 'الكود غلط أو اتستخدم قبل كده');
        }

        Http::json(['token' => Auth::tokenFor($result['id']), 'user' => self::profile($result['id'])]);
    }

    /** Eight one-time codes, shaped to be easy to read out and to type back. */
    private static function newRecoveryCodes(int $count): array
    {
        $alphabet = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
        $codes = [];
        for ($i = 0; $i < $count; $i++) {
            $raw = '';
            for ($j = 0; $j < 10; $j++) {
                $raw .= $alphabet[random_int(0, strlen($alphabet) - 1)];
            }
            $codes[] = substr($raw, 0, 5) . '-' . substr($raw, 5);
        }
        return $codes;
    }

    /** Only the hash is kept, so a database leak does not hand out accounts. */
    private static function codeHash(string $code): string
    {
        return hash('sha256', strtoupper(preg_replace('/[^A-Za-z0-9]/', '', $code) ?? ''));
    }

    private static function storeRecoveryCodes(PDO $pdo, string $userId, array $codes): void
    {
        $st = $pdo->prepare('insert into recovery_codes (user_id, code_hash) values (:id, :h)');
        foreach ($codes as $code) {
            $st->execute([':id' => $userId, ':h' => self::codeHash($code)]);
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
