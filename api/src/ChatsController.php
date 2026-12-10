<?php
declare(strict_types=1);

/** The chat list, opening a direct chat, creating a group, members, read state. */
final class ChatsController
{
    /** Archives or unarchives this chat for me only. */
    public static function archive(string $conversationId): never
    {
        $me = Auth::user();
        $body = Http::body();
        $archived = !isset($body['archived']) || (bool) $body['archived'];
        $changed = Db::asUser($me['id'], function (PDO $pdo) use ($conversationId, $me, $archived): bool {
            $st = $pdo->prepare('update members set archived_at = case when :a then now() else null end
                                 where conversation_id = :conv and user_id = :me');
            $st->execute([
                ':a' => $archived ? 'true' : 'false',
                ':conv' => $conversationId, ':me' => $me['id'],
            ]);
            return $st->rowCount() > 0;
        });
        if (!$changed) {
            Http::error(404, 'not_found', 'المحادثة دي مش موجودة');
        }
        Http::json(['archived' => $archived]);
    }

    /** Mutes or unmutes this chat for me only. */
    public static function mute(string $conversationId): never
    {
        $me = Auth::user();
        $body = Http::body();
        $muted = !isset($body['muted']) || (bool) $body['muted'];
        $until = null;
        if ($muted) {
            $duration = (string) ($body['duration'] ?? 'always');
            $until = match ($duration) {
                '8h' => gmdate('Y-m-d H:i:sP', time() + 8 * 3600),
                '1w' => gmdate('Y-m-d H:i:sP', time() + 7 * 86400),
                default => null,
            };
        }
        $changed = Db::asUser($me['id'], function (PDO $pdo) use ($conversationId, $me, $muted, $until): bool {
            $st = $pdo->prepare('update members set muted = :m, muted_until = cast(:u as timestamptz)
                                 where conversation_id = :conv and user_id = :me');
            $st->execute([
                ':m' => $muted ? 'true' : 'false', ':u' => $until,
                ':conv' => $conversationId, ':me' => $me['id'],
            ]);
            return $st->rowCount() > 0;
        });
        if (!$changed) {
            Http::error(404, 'not_found', 'المحادثة دي مش موجودة');
        }
        Http::json(['muted' => $muted, 'muted_until' => $until]);
    }

    /**
     * Delete a chat for me only. It is not destroyed: it moves to the trash for
     * 30 days, the other side keeps it, and restoring brings it back untouched.
     */
    /** "Someone is typing": a heartbeat that goes stale by itself after six seconds. */
    public static function typing(string $conversationId): never
    {
        $me = Auth::user();
        Db::asOwner(function (PDO $pdo) use ($conversationId, $me): void {
            $st = $pdo->prepare('select 1 from members where conversation_id = :conv and user_id = :me');
            $st->execute([':conv' => $conversationId, ':me' => $me['id']]);
            if ($st->fetchColumn() === false) {
                Http::error(404, 'not_found', 'المحادثة دي مش موجودة');
            }
            $up = $pdo->prepare('insert into chat_typing (conversation_id, user_id, at)
                                 values (:conv, :me, now())
                                 on conflict (conversation_id, user_id) do update set at = now()');
            $up->execute([':conv' => $conversationId, ':me' => $me['id']]);
        });
        Http::json(['ok' => true]);
    }

    /** Everyone else in this chat who typed in the last six seconds. */
    public static function typingPeers(string $conversationId): never
    {
        $me = Auth::user();
        $names = Db::asOwner(function (PDO $pdo) use ($conversationId, $me): array {
            $st = $pdo->prepare('select 1 from members where conversation_id = :conv and user_id = :me');
            $st->execute([':conv' => $conversationId, ':me' => $me['id']]);
            if ($st->fetchColumn() === false) {
                Http::error(404, 'not_found', 'المحادثة دي مش موجودة');
            }
            $rows = $pdo->prepare("select p.display_name
                                   from chat_typing t join profiles p on p.id = t.user_id
                                   where t.conversation_id = :conv and t.user_id <> :me
                                     and t.at > now() - interval '6 seconds'
                                   order by t.at desc limit 4");
            $rows->execute([':conv' => $conversationId, ':me' => $me['id']]);
            return array_map(static fn(array $r): string => (string) $r['display_name'], $rows->fetchAll());
        });
        Http::json(['typing' => $names]);
    }

    public static function destroy(string $conversationId): never
    {
        $me = Auth::user();
        $changed = Db::asUser($me['id'], function (PDO $pdo) use ($conversationId, $me): bool {
            $st = $pdo->prepare('update members set deleted_at = now()
                                 where conversation_id = :conv and user_id = :me and deleted_at is null');
            $st->execute([':conv' => $conversationId, ':me' => $me['id']]);
            return $st->rowCount() > 0;
        });
        if (!$changed) {
            Http::error(404, 'not_found', 'المحادثة دي مش موجودة');
        }
        Http::json(['ok' => true, 'trash_days' => 30]);
    }

    public static function index(): never
    {
        $me = Auth::user();
        $chats = Db::asUser($me['id'], function (PDO $pdo) use ($me): array {
            $st = $pdo->prepare(
                "select c.id, c.kind, c.title, c.photo_path, c.updated_at, c.only_admins_post, me.role as my_role,
                        me.last_read_at, me.muted, me.muted_until, me.archived_at,
                        case when c.kind = 'direct' then other.display_name else c.title end as display_name,
                        case when c.kind = 'direct' then other.avatar_path else c.photo_path end as display_avatar,
                        case when c.kind = 'direct' then other.id end as other_user_id,
                        last_msg.body as last_body,
                        last_msg.image_path as last_image_path,
                        last_msg.created_at as last_at,
                        last_msg.sender_id as last_sender_id,
                        (select count(*) from messages m
                          where m.conversation_id = c.id
                            and m.created_at > me.last_read_at
                            and m.sender_id <> :me_unread
                            and m.event is null
                            and (me.history_from is null or m.created_at >= me.history_from)
                            and (me.cleared_at is null or m.created_at > me.cleared_at)) as unread
                 from conversations c
                 join members me on me.conversation_id = c.id and me.user_id = :me
                 left join lateral (
                   select p.id, p.display_name, p.avatar_path
                   from members m2 join profiles p on p.id = m2.user_id
                   where m2.conversation_id = c.id and m2.user_id <> :me_other
                   limit 1
                 ) other on true
                 left join lateral (
                   select m.body, m.image_path, m.created_at, m.sender_id
                   from messages m where m.conversation_id = c.id
                     and m.event is null
                     and (me.history_from is null or m.created_at >= me.history_from)
                     and (me.cleared_at is null or m.created_at > me.cleared_at)
                   order by m.created_at desc limit 1
                 ) last_msg on true
                 where me.deleted_at is null
                   and (me.cleared_at is null or last_msg.created_at is not null)
                 order by coalesce(last_msg.created_at, c.updated_at) desc
                 limit 100"
            );
            $st->execute([':me' => $me['id'], ':me_unread' => $me['id'], ':me_other' => $me['id']]);
            return $st->fetchAll();
        });

        foreach ($chats as &$chat) {
            $chat['unread'] = (int) $chat['unread'];
            // A mute that has run out no longer counts.
            $chat['archived'] = !empty($chat['archived_at']);
            $chat['muted'] = (bool) $chat['muted']
                && (empty($chat['muted_until']) || strtotime((string) $chat['muted_until']) > time());

            $chat['display_avatar_url'] = Storage::signedUrl($chat['display_avatar']);
            $chat['last_image_url'] = Storage::signedUrl($chat['last_image_path']);
        }
        unset($chat);

        Http::json(['chats' => $chats]);
    }

    public static function direct(): never
    {
        $me = Auth::user();
        $body = Http::body();
        $other = Http::requireString($body, 'user_id', 40);
        if ($other === $me['id']) {
            Http::error(422, 'self_chat', 'مش هتقدر تفتح محادثة مع نفسك');
        }

        Db::asUser($me['id'], function (PDO $pdo) use ($other, $me): void {
            $st = $pdo->prepare('select public.blocked_between(:me, :other)');
            $st->execute([':me' => $me['id'], ':other' => $other]);
            if ($st->fetchColumn() === true) {
                Http::error(403, 'blocked', 'مش هتقدر تفتح محادثة مع الشخص ده');
            }
        });

        $id = Db::asUser($me['id'], function (PDO $pdo) use ($other): ?string {
            $st = $pdo->prepare('select public.start_direct(:other) as id');
            $st->execute([':other' => $other]);
            $id = $st->fetchColumn();
            return $id === false ? null : (string) $id;
        });

        if ($id === null) {
            Http::error(500, 'chat_failed', 'مش عارفين نفتح المحادثة، جرب تاني');
        }
        Http::json(['conversation_id' => $id], 201);
    }

    public static function group(): never
    {
        $me = Auth::user();
        $body = Http::body();
        $title = Http::requireString($body, 'title', 80);
        $members = $body['member_ids'] ?? [];
        if (!is_array($members)) {
            Http::error(422, 'bad_members', 'member_ids لازم تكون ليستة');
        }
        $members = array_values(array_filter(array_map('strval', $members), static fn (string $id): bool => $id !== ''));
        if ($members === []) {
            Http::error(422, 'bad_members', 'اختار عضو واحد على الأقل');
        }
        $photo = isset($body['photo_path']) ? (string) $body['photo_path'] : null;
        $adminsOnly = !empty($body['only_admins_post']) && $body['only_admins_post'] !== 'false';

        $id = Db::asUser($me['id'], function (PDO $pdo) use ($title, $members, $photo, $adminsOnly): ?string {
            $st = $pdo->prepare("select public.create_group(:title, :members::uuid[], :photo) as id");
            $st->execute([
                ':title' => $title,
                ':members' => '{' . implode(',', $members) . '}',
                ':photo' => $photo,
            ]);
            $id = $st->fetchColumn();
            if ($id !== false && $adminsOnly) {
                $up = $pdo->prepare('update conversations set only_admins_post = true where id = :id');
                $up->execute([':id' => $id]);
            }
            return $id === false ? null : (string) $id;
        });

        if ($id === null) {
            Http::error(500, 'group_failed', 'مش عارفين نعمل الجروب، جرب تاني');
        }
        Http::json(['conversation_id' => $id], 201);
    }

    public static function show(string $conversationId): never
    {
        $me = Auth::user();
        $data = Db::asUser($me['id'], function (PDO $pdo) use ($conversationId, $me): array {
            Guard::member($pdo, $conversationId);
            $st = $pdo->prepare('select id, kind, title, photo_path, created_by, created_at, updated_at, only_admins_post
                                 from conversations where id = :id');
            $st->execute([':id' => $conversationId]);
            $conversation = $st->fetch() ?: [];

            // No phone numbers and no other people's read positions in a group:
            // each member only ever sees their own.
            $st = $pdo->prepare(
                'select m.user_id, m.role, m.joined_at, (m.history_from is not null) as history_hidden, m.muted, m.muted_until,
                        case when m.user_id = :me then m.last_read_at end as last_read_at,
                        p.display_name, p.avatar_path, p.is_assistant
                 from members m join profiles p on p.id = m.user_id
                 where m.conversation_id = :id
                 order by m.joined_at'
            );
            $st->execute([':id' => $conversationId, ':me' => $me['id']]);
            $members = $st->fetchAll();

            $isAdmin = false;
            foreach ($members as $member) {
                if ($member['user_id'] === $me['id'] && $member['role'] === 'admin') {
                    $isAdmin = true;
                }
            }
            return ['conversation' => $conversation, 'members' => $members, 'is_admin' => $isAdmin];
        });

        $data['conversation']['photo_url'] = Storage::signedUrl($data['conversation']['photo_path'] ?? null);
        foreach ($data['members'] as &$member) {
            $member['avatar_url'] = Storage::signedUrl($member['avatar_path']);
        }
        unset($member);

        if (!$data['is_admin']) {
            foreach ($data['members'] as &$hm) { unset($hm['history_hidden']); }
            unset($hm);
        }
        Http::json($data);
    }

    /**
     * The caller opened the thread. last_read_at is always moved so their own
     * unread badge clears, while read_shared_at only moves when they allow read
     * receipts, because that is the value the other side sees.
     */
    public static function read(string $conversationId): never
    {
        $me = Auth::user();
        $share = !empty($me['read_receipts']);
        Db::asUser($me['id'], function (PDO $pdo) use ($conversationId, $me, $share): void {
            Guard::member($pdo, $conversationId);
            $sql = $share
                ? 'update members set last_read_at = now(), read_shared_at = now()
                   where conversation_id = :conv and user_id = :me'
                : 'update members set last_read_at = now()
                   where conversation_id = :conv and user_id = :me';
            $st = $pdo->prepare($sql);
            $st->execute([':conv' => $conversationId, ':me' => $me['id']]);
        });
        Http::json(['ok' => true]);
    }

    public static function addMember(string $conversationId): never
    {
        $me = Auth::user();
        $body = Http::body();
        $userId = Http::requireString($body, 'user_id', 40);

        Db::asUser($me['id'], function (PDO $pdo) use ($conversationId, $userId): void {
            Guard::admin($pdo, $conversationId);
            $st = $pdo->prepare(
                "insert into members (conversation_id, user_id, history_from) values (:conv, :user, now())
                 on conflict (conversation_id, user_id) do nothing"
            );
            $st->execute([':conv' => $conversationId, ':user' => $userId]);
            if ($st->rowCount() > 0) {
                self::memberEvent($pdo, $conversationId, $userId, 'member_joined', null);
            }
        });

        Http::json(['ok' => true], 201);
    }

    public static function removeMember(string $conversationId, string $userId): never
    {
        $me = Auth::user();
        Db::asUser($me['id'], function (PDO $pdo) use ($conversationId, $userId): void {
            $st = $pdo->prepare('delete from members where conversation_id = :conv and user_id = :user');
            $st->execute([':conv' => $conversationId, ':user' => $userId]);
            if ($st->rowCount() === 0) {
                Http::error(404, 'not_found', 'العضو ده مش في المحادثة');
            }
        });
        Http::json(['ok' => true]);
    }

    /** The notice shown in the thread when someone joins or leaves. The actor is the member it is about. */
    public static function memberEvent(PDO $pdo, string $conversationId, string $actorId, string $event, ?string $via): void
    {
        $st = $pdo->prepare(
            "insert into messages (conversation_id, sender_id, body, event, event_via)
             values (:conv, :actor, '', :event, :via)"
        );
        $st->execute([':conv' => $conversationId, ':actor' => $actorId, ':event' => $event, ':via' => $via]);
    }

    private static function newCode(): string
    {
        return bin2hex(random_bytes(12));
    }

    private static function inviteUrl(string $code): string
    {
        $base = rtrim((string) Config::get('APP_URL', 'https://yoviachat.vercel.app'), '/');
        return $base . '/#/join/' . $code;
    }

    /** GET /api/chats/{id}/invite : admins only. Creates the code on first use. */
    public static function invite(string $conversationId): never
    {
        $me = Auth::user();
        $code = Db::asUser($me['id'], function (PDO $pdo) use ($conversationId): string {
            Guard::admin($pdo, $conversationId);
            $st = $pdo->prepare("select invite_code from conversations where id = :id and kind = 'group'");
            $st->execute([':id' => $conversationId]);
            $row = $st->fetch();
            if ($row === false) {
                Http::error(404, 'not_found', 'المحادثة دي مش موجودة عندك');
            }
            if ($row['invite_code'] !== null && $row['invite_code'] !== '') {
                return (string) $row['invite_code'];
            }
            $code = self::newCode();
            $up = $pdo->prepare('update conversations set invite_code = :c where id = :id');
            $up->execute([':c' => $code, ':id' => $conversationId]);
            return $code;
        });
        Http::json(['code' => $code, 'url' => self::inviteUrl($code)]);
    }

    /** POST /api/chats/{id}/invite/reset : admins only. The old link stops working at once. */
    public static function inviteReset(string $conversationId): never
    {
        $me = Auth::user();
        $code = Db::asUser($me['id'], function (PDO $pdo) use ($conversationId): string {
            Guard::admin($pdo, $conversationId);
            $code = self::newCode();
            $up = $pdo->prepare("update conversations set invite_code = :c where id = :id and kind = 'group'");
            $up->execute([':c' => $code, ':id' => $conversationId]);
            if ($up->rowCount() === 0) {
                Http::error(404, 'not_found', 'المحادثة دي مش موجودة عندك');
            }
            return $code;
        });
        Http::json(['code' => $code, 'url' => self::inviteUrl($code)]);
    }

    private static function validCode(string $code): string
    {
        if (!preg_match('/^[0-9a-f]{24}$/', $code)) {
            Http::error(404, 'invite_invalid', 'اللينك ده مش شغال');
        }
        return $code;
    }

    /** GET /api/invites/{code} : what the person sees before they join. */
    public static function invitePreview(string $code): never
    {
        $me = Auth::user();
        $code = self::validCode($code);
        $data = Db::asOwner(function (PDO $pdo) use ($code, $me): ?array {
            $st = $pdo->prepare(
                "select c.id, c.title, c.photo_path,
                        (select count(*) from members m where m.conversation_id = c.id) as member_count,
                        exists (select 1 from members m where m.conversation_id = c.id and m.user_id = :me) as already_member
                 from conversations c where c.invite_code = :code and c.kind = 'group'"
            );
            $st->execute([':code' => $code, ':me' => $me['id']]);
            $row = $st->fetch();
            return $row === false ? null : $row;
        });
        if ($data === null) {
            Http::error(404, 'invite_invalid', 'اللينك ده مش شغال');
        }
        $already = $data['already_member'] === true || $data['already_member'] === 't';
        Http::json([
            'title' => $data['title'],
            'photo_url' => Storage::signedUrl($data['photo_path']),
            'member_count' => (int) $data['member_count'],
            'already_member' => $already,
            'conversation_id' => $already ? $data['id'] : null,
        ]);
    }

    /** POST /api/invites/{code}/join */
    public static function inviteJoin(string $code): never
    {
        $me = Auth::user();
        $code = self::validCode($code);
        $result = Db::asOwner(function (PDO $pdo) use ($code, $me): array {
            $st = $pdo->prepare("select id from conversations where invite_code = :code and kind = 'group' for update");
            $st->execute([':code' => $code]);
            $conv = $st->fetchColumn();
            if ($conv === false) {
                Http::error(404, 'invite_invalid', 'اللينك ده مش شغال');
            }
            $conv = (string) $conv;

            $st = $pdo->prepare('select deleted_at from members where conversation_id = :c and user_id = :u');
            $st->execute([':c' => $conv, ':u' => $me['id']]);
            $existing = $st->fetch();
            if ($existing !== false) {
                if ($existing['deleted_at'] !== null) {
                    $pdo->prepare('update members set deleted_at = null where conversation_id = :c and user_id = :u')
                        ->execute([':c' => $conv, ':u' => $me['id']]);
                }
                return ['conversation_id' => $conv, 'joined' => false, 'already_member' => true];
            }

            $st = $pdo->prepare(
                "select 1 from members m
                 where m.conversation_id = :c and m.role = 'admin' and public.blocked_between(m.user_id, :u)
                 limit 1"
            );
            $st->execute([':c' => $conv, ':u' => $me['id']]);
            if ($st->fetchColumn() !== false) {
                Http::error(403, 'blocked', 'مش هتقدر تدخل الجروب ده');
            }

            $pdo->prepare("insert into members (conversation_id, user_id, role, history_from) values (:c, :u, 'member', now())")
                ->execute([':c' => $conv, ':u' => $me['id']]);
            self::memberEvent($pdo, $conv, (string) $me['id'], 'member_joined', 'invite_link');
            return ['conversation_id' => $conv, 'joined' => true, 'already_member' => false];
        });
        Http::json($result);
    }

    /** POST /api/chats/{id}/leave */
    public static function leave(string $conversationId): never
    {
        $me = Auth::user();
        Db::asOwner(function (PDO $pdo) use ($conversationId, $me): void {
            $st = $pdo->prepare(
                "select m.role, c.kind from members m join conversations c on c.id = m.conversation_id
                 where m.conversation_id = :c and m.user_id = :u"
            );
            $st->execute([':c' => $conversationId, ':u' => $me['id']]);
            $row = $st->fetch();
            if ($row === false) {
                Http::error(404, 'not_found', 'المحادثة دي مش موجودة عندك');
            }
            if ($row['kind'] !== 'group') {
                Http::error(422, 'not_group', 'تقدر تخرج من الجروبات بس');
            }
            self::memberEvent($pdo, $conversationId, (string) $me['id'], 'member_left', null);
            $pdo->prepare('delete from members where conversation_id = :c and user_id = :u')
                ->execute([':c' => $conversationId, ':u' => $me['id']]);
            if ($row['role'] === 'admin') {
                $st = $pdo->prepare("select count(*) from members where conversation_id = :c and role = 'admin'");
                $st->execute([':c' => $conversationId]);
                if ((int) $st->fetchColumn() === 0) {
                    $pdo->prepare(
                        "update members set role = 'admin' where conversation_id = :c and user_id = (
                           select user_id from members where conversation_id = :c2 order by joined_at limit 1)"
                    )->execute([':c' => $conversationId, ':c2' => $conversationId]);
                }
            }
        });
        Http::json(['ok' => true]);
    }

    /** POST /api/chats/{id}/settings : admins only. */
    public static function settings(string $conversationId): never
    {
        $me = Auth::user();
        $body = Http::body();
        if (!array_key_exists('only_admins_post', $body)) {
            Http::error(422, 'bad_settings', 'مفيش إعداد تغيّره');
        }
        $value = $body['only_admins_post'] === true || $body['only_admins_post'] === 'true' || $body['only_admins_post'] === 1;
        Db::asUser($me['id'], function (PDO $pdo) use ($conversationId, $value): void {
            Guard::admin($pdo, $conversationId);
            $up = $pdo->prepare("update conversations set only_admins_post = :v where id = :id and kind = 'group'");
            $up->bindValue(':v', $value, PDO::PARAM_BOOL);
            $up->bindValue(':id', $conversationId);
            $up->execute();
            if ($up->rowCount() === 0) {
                Http::error(404, 'not_found', 'المحادثة دي مش موجودة عندك');
            }
        });
        Http::json(['ok' => true, 'only_admins_post' => $value]);
    }

    /** GET /api/chats/{id}/history/share?user_id=&from=&to= : exactly what an admin would share, nothing is sent. */
    public static function historyPreview(string $conversationId): never
    {
        $me = Auth::user();
        if (!HistoryScope::allowed($me)) {
            Http::error(404, 'not_found', 'الصفحة دي مش موجودة');
        }
        $userId = (string) Http::query('user_id', '');
        $range = self::historyRange(Http::query('from'), Http::query('to'));
        $state = self::historyState($me['id'], $conversationId, $userId, $range);
        $out = $state['public'];
        $out['scope_token'] = HistoryScope::token($state['scope']);
        $out['expires_in'] = HistoryScope::PREVIEW_SECONDS;
        Http::json($out);
    }

    /** POST /api/chats/{id}/history/share {user_id, confirm:true, scope_token} : share exactly the reviewed text. */
    public static function historyShare(string $conversationId): never
    {
        $me = Auth::user();
        if (!HistoryScope::allowed($me)) {
            Http::error(404, 'not_found', 'الصفحة دي مش موجودة');
        }
        $body = Http::body();
        $userId = Http::requireString($body, 'user_id', 40);
        self::assertAdmin($me['id'], $conversationId);
        if (($body['confirm'] ?? false) !== true) {
            Http::error(422, 'confirm_required', 'لازم تأكد قبل ما تشارك الرسايل القديمة');
        }
        $token = (string) ($body['scope_token'] ?? '');
        if ($token === '') {
            Http::error(422, 'preview_required', 'افتح معاينة الرسايل القديمة الأول، وبعدين أكد');
        }
        $scope = HistoryScope::read($token);
        if ($scope === null || ($scope['user'] ?? '') !== $userId || ($scope['conversation'] ?? '') !== $conversationId) {
            Http::error(422, 'preview_invalid', 'المعاينة دي مش صح، اعملها من جديد');
        }
        // The reviewed range travels inside the token, so the same set is derived again here.
        $range = [
            'from' => (string) ($scope['range_from'] ?? ''),
            'to' => (string) ($scope['range_to'] ?? ''),
        ];
        $state = self::historyState($me['id'], $conversationId, $userId, $range);
        $checked = HistoryScope::check($token, $state['scope']);
        if ($checked === 'expired' || $checked === 'changed') {
            // Hand back a fresh, confirmable preview of what is there now.
            $again = $state['public'];
            $again['scope_token'] = HistoryScope::token($state['scope']);
            $again['expires_in'] = HistoryScope::PREVIEW_SECONDS;
            if ($checked === 'expired') {
                Http::error(409, 'preview_expired', 'المعاينة دي قديمة، اعمل معاينة تانية', ['preview' => $again]);
            }
            Http::error(409, 'scope_changed', 'اللي هيتشارك اتغير بعد المعاينة. راجع المعاينة تاني قبل ما تأكد', ['preview' => $again]);
        }
        if ($checked !== 'ok') {
            Http::error(422, 'preview_invalid', 'المعاينة دي مش صح، اعملها من جديد');
        }
        $rows = $state['rows'];
        $cutoff = $state['cutoff'];
        $digest = $state['scope']['set'];
        Db::asOwner(function (PDO $pdo) use ($conversationId, $userId, $me, $cutoff, $digest, $rows): void {
            $pdo->prepare('delete from shared_history where conversation_id = :c and user_id = :u')
                ->execute([':c' => $conversationId, ':u' => $userId]);
            $ins = $pdo->prepare(
                'insert into shared_history (conversation_id, message_id, user_id, granted_by, member_history_from, set_digest)
                 values (:c, :m, :u, :by, :hf, :digest)
                 on conflict (message_id, user_id) do update set granted_at = now()'
            );
            foreach ($rows as $row) {
                $ins->execute([
                    ':c' => $conversationId,
                    ':m' => $row['id'],
                    ':u' => $userId,
                    ':by' => $me['id'],
                    ':hf' => $cutoff,
                    ':digest' => $digest,
                ]);
            }
        });
        Http::json([
            'ok' => true,
            'text_only' => true,
            'shared_count' => count($rows),
            'attachments_excluded' => $state['public']['attachments_excluded'],
        ]);
    }

    /** POST /api/chats/{id}/history/revoke {user_id} : take a shared block back. */
    public static function historyRevoke(string $conversationId): never
    {
        $me = Auth::user();
        if (!HistoryScope::allowed($me)) {
            Http::error(404, 'not_found', 'الصفحة دي مش موجودة');
        }
        $body = Http::body();
        $userId = Http::requireString($body, 'user_id', 40);
        if (!preg_match('/^[0-9a-fA-F-]{36}$/', $userId)) {
            Http::error(422, 'bad_user', 'العضو ده مش صح');
        }
        self::assertAdmin($me['id'], $conversationId);
        $removed = Db::asUser($me['id'], function (PDO $pdo) use ($conversationId, $userId): int {
            Guard::admin($pdo, $conversationId);
            $st = $pdo->prepare('select count(*) from shared_history where conversation_id = :c and user_id = :u');
            $st->execute([':c' => $conversationId, ':u' => $userId]);
            return (int) $st->fetchColumn();
        });
        Db::asOwner(function (PDO $pdo) use ($conversationId, $userId): void {
            $pdo->prepare('delete from shared_history where conversation_id = :c and user_id = :u')
                ->execute([':c' => $conversationId, ':u' => $userId]);
        });
        Http::json(['ok' => true, 'revoked_count' => $removed]);
    }

    /** Admin only, checked before anything else so a non-admin never gets a useful answer. */
    private static function assertAdmin(string $meId, string $conversationId): void
    {
        Db::asUser($meId, function (PDO $pdo) use ($conversationId): void {
            Guard::admin($pdo, $conversationId);
        });
    }

    /** @return array{from: string, to: string} wall-clock bounds, empty for "everything before the cutoff" */
    private static function historyRange(?string $from, ?string $to): array
    {
        $clean = [];
        foreach (['from' => $from, 'to' => $to] as $key => $value) {
            $value = trim((string) $value);
            if ($value === '') {
                $clean[$key] = '';
                continue;
            }
            try {
                $when = new DateTimeImmutable($value);
            } catch (Throwable $e) {
                Http::error(422, 'bad_range', 'المدى الزمني ده مش صح');
            }
            $clean[$key] = $when->setTimezone(new DateTimeZone('UTC'))->format('Y-m-d\TH:i:s.u\Z');
        }
        if ($clean['from'] !== '' && $clean['to'] !== '' && strcmp($clean['from'], $clean['to']) > 0) {
            Http::error(422, 'bad_range', 'بداية المدى بعد نهايته');
        }
        return $clean;
    }

    /** @return array{public: array, scope: array, rows: array, cutoff: string} */
    private static function historyState(string $meId, string $conversationId, string $userId, array $range): array
    {
        if (!preg_match('/^[0-9a-fA-F-]{36}$/', $userId)) {
            Http::error(422, 'bad_user', 'العضو ده مش صح');
        }
        return Db::asUser($meId, function (PDO $pdo) use ($conversationId, $userId, $meId, $range): array {
            Guard::admin($pdo, $conversationId);
            $st = $pdo->prepare(
                'select m.history_from, p.display_name from members m join profiles p on p.id = m.user_id
                 where m.conversation_id = :c and m.user_id = :u'
            );
            $st->execute([':c' => $conversationId, ':u' => $userId]);
            $row = $st->fetch();
            if ($row === false) {
                Http::error(404, 'not_found', 'العضو ده مش في المحادثة');
            }
            if ($row['history_from'] === null) {
                Http::error(422, 'nothing_to_share', 'العضو ده شايف الرسايل القديمة أصلاً');
            }
            $cutoff = (string) $row['history_from'];

            $bounds = ' and m.created_at < :cutoff';
            $params = [':c' => $conversationId, ':cutoff' => $cutoff];
            if ($range['from'] !== '') {
                $bounds .= ' and m.created_at >= :from_ts';
                $params[':from_ts'] = $range['from'];
            }
            if ($range['to'] !== '') {
                $bounds .= ' and m.created_at <= :to_ts';
                $params[':to_ts'] = $range['to'];
            }

            $text = $pdo->prepare(
                'select m.id, m.created_at, m.body from messages m
                 where m.conversation_id = :c and m.event is null and m.deleted_at is null'
                . $bounds
                . ' and m.image_path is null and m.file_path is null and not m.sticker
                 order by m.created_at asc'
            );
            $text->execute($params);
            $rows = $text->fetchAll();
            if ($rows === []) {
                Http::error(422, 'nothing_to_share', 'مفيش رسايل نصية في المدى ده تتشارك');
            }

            $skipped = $pdo->prepare(
                'select count(*) from messages m
                 where m.conversation_id = :c and m.event is null and m.deleted_at is null'
                . $bounds
                . ' and (m.image_path is not null or m.file_path is not null or m.sticker)'
            );
            $skipped->execute($params);
            $attachments = (int) $skipped->fetchColumn();

            $members = $pdo->prepare(
                'select user_id, role, joined_at, deleted_at, history_from from members where conversation_id = :c'
            );
            $members->execute([':c' => $conversationId]);
            $memberRows = $members->fetchAll();

            $sample = [];
            foreach (array_slice($rows, 0, 3) as $one) {
                $sample[] = ['at' => (string) $one['created_at'], 'body' => mb_substr((string) $one['body'], 0, 120)];
            }
            $first = (string) $rows[0]['created_at'];
            $last = (string) $rows[count($rows) - 1]['created_at'];

            return [
                'public' => [
                    'user_id' => $userId,
                    'display_name' => (string) $row['display_name'],
                    'text_only' => true,
                    'message_count' => count($rows),
                    'attachments_excluded' => $attachments,
                    'from' => $first,
                    'to' => $last,
                    'range' => $range,
                    'sample' => $sample,
                    'notice' => 'المشاركة دي نص بس: الصور والملفات والاستيكرات القديمة مش هتتشارك.',
                ],
                'scope' => [
                    'conversation' => $conversationId,
                    'admin' => $meId,
                    'user' => $userId,
                    'range_from' => $range['from'],
                    'range_to' => $range['to'],
                    'first' => $first,
                    'last' => $last,
                    'count' => (string) count($rows),
                    'set' => HistoryScope::digest($rows),
                    'members' => HistoryScope::membershipDigest($memberRows, $userId),
                ],
                'rows' => $rows,
                'cutoff' => $cutoff,
            ];
        });
    }
}
