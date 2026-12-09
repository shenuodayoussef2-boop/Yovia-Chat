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
                "select c.id, c.kind, c.title, c.photo_path, c.updated_at,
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

        $id = Db::asUser($me['id'], function (PDO $pdo) use ($title, $members, $photo): ?string {
            $st = $pdo->prepare("select public.create_group(:title, :members::uuid[], :photo) as id");
            $st->execute([
                ':title' => $title,
                ':members' => '{' . implode(',', $members) . '}',
                ':photo' => $photo,
            ]);
            $id = $st->fetchColumn();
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
            $st = $pdo->prepare('select id, kind, title, photo_path, created_by, created_at, updated_at
                                 from conversations where id = :id');
            $st->execute([':id' => $conversationId]);
            $conversation = $st->fetch() ?: [];

            // No phone numbers and no other people's read positions in a group:
            // each member only ever sees their own.
            $st = $pdo->prepare(
                'select m.user_id, m.role, m.joined_at, m.muted, m.muted_until,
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
                "insert into members (conversation_id, user_id) values (:conv, :user)
                 on conflict (conversation_id, user_id) do nothing"
            );
            $st->execute([':conv' => $conversationId, ':user' => $userId]);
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
}
