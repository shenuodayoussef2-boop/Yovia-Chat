<?php
declare(strict_types=1);

/** Health check, people search, statuses, and the call log. */
final class MiscController
{
    public static function health(): never
    {
        Http::json(['ok' => true, 'app' => 'yovia-chat-api', 'php' => PHP_VERSION, 'time' => gmdate('c')]);
    }

    public static function users(): never
    {
        $me = Auth::user();
        $query = trim((string) (Http::query('q') ?? ''));
        $like = '%' . str_replace(['%', '_'], ['\%', '\_'], $query) . '%';

        $users = Db::asUser($me['id'], function (PDO $pdo) use ($me, $like): array {
            $st = $pdo->prepare(
                'select id, phone, display_name, username, avatar_path, is_assistant, last_seen_at
                 from profiles
                 where id <> :me and (display_name ilike :q or coalesce(phone, \'\') like :q
                                      or coalesce(username, \'\') ilike :q2)
                 order by is_assistant desc, display_name
                 limit 30'
            );
            $st->execute([':me' => $me['id'], ':q' => $like, ':q2' => $like]);
            return $st->fetchAll();
        });

        foreach ($users as &$user) {
            $user['avatar_url'] = Storage::signedUrl($user['avatar_path']);
        }
        unset($user);

        Http::json(['users' => $users]);
    }


    /** Post one signalling message (offer, answer, ICE, hang-up). */
    public static function callSignalPost(): never
    {
        $me = Auth::user();
        $body = Http::body();
        $cid = Http::requireString($body, 'conversation_id', 40);
        $callId = Http::requireString($body, 'call_id', 60);
        $kind = Http::requireString($body, 'kind', 12);
        if (!in_array($kind, ['ring', 'offer', 'answer', 'ice', 'decline', 'hangup'], true)) {
            Http::error(422, 'bad_kind', 'نوع الإشارة غلط');
        }
        $payload = $body['payload'] ?? null;

        Db::asUser($me['id'], function (PDO $pdo) use ($me, $cid, $callId, $kind, $payload): void {
            $pdo->exec("delete from call_signals where created_at < now() - interval '1 hour'");
            $st = $pdo->prepare(
                'insert into call_signals (conversation_id, call_id, from_user, kind, payload)
                 values (:c, :k, :f, :kind, cast(:p as jsonb))'
            );
            $st->execute([
                ':c' => $cid,
                ':k' => $callId,
                ':f' => $me['id'],
                ':kind' => $kind,
                ':p' => $payload === null ? null : json_encode($payload, JSON_UNESCAPED_UNICODE),
            ]);
        });

        Http::json(['ok' => true], 201);
    }

    /** Everything addressed to me since the given time, newest last. */
    public static function callSignalGet(): never
    {
        $me = Auth::user();
        $since = trim((string) (Http::query('since') ?? ''));

        $rows = Db::asUser($me['id'], function (PDO $pdo) use ($me, $since): array {
            $st = $pdo->prepare(
                'select id, conversation_id, call_id, from_user, kind, payload, created_at
                 from call_signals
                 where from_user <> :me
                   and created_at > coalesce(cast(:since as timestamptz), now() - interval \'2 minutes\')
                 order by created_at asc
                 limit 200'
            );
            $st->execute([':me' => $me['id'], ':since' => $since === '' ? null : $since]);
            return $st->fetchAll();
        });

        Http::json(['signals' => $rows]);
    }

    public static function statuses(): never
    {
        $me = Auth::user();
        $rows = Db::asUser($me['id'], function (PDO $pdo) use ($me): array {
            $st = $pdo->prepare(
                'select s.id, s.user_id, s.body, s.bg, s.created_at, s.expires_at,
                        p.display_name, p.avatar_path,
                        case when s.user_id = :me_views then
                          (select count(*) from status_views v where v.status_id = s.id)
                        end as view_count
                 from statuses s join profiles p on p.id = s.user_id
                 where s.expires_at > now()
                   and (s.user_id = :me or public.shares_conversation(s.user_id))
                 order by s.created_at desc
                 limit 100'
            );
            $st->execute([':me' => $me['id'], ':me_views' => $me['id']]);
            return $st->fetchAll();
        });

        // My own reactions are read with the service role: the reactions table has no
        // policy that lets a client read it directly, so the API fills this in.
        $ids = array_map(static fn (array $row): string => (string) $row['id'], $rows);
        $mine = [];
        if ($ids) {
            $mine = Db::asOwner(function (PDO $pdo) use ($ids, $me): array {
                $st = $pdo->prepare(
                    'select status_id, emoji from status_reactions
                     where user_id = :user and status_id = any(cast(:ids as uuid[]))'
                );
                $st->execute([':user' => $me['id'], ':ids' => '{' . implode(',', $ids) . '}']);
                $out = [];
                foreach ($st->fetchAll() as $row) {
                    $out[(string) $row['status_id']] = (string) $row['emoji'];
                }
                return $out;
            });
        }

        foreach ($rows as &$row) {
            $row['avatar_url'] = Storage::signedUrl($row['avatar_path']);
            // Only the owner ever gets a count, and only their own statuses carry one.
            $row['view_count'] = $row['view_count'] === null ? null : (int) $row['view_count'];
            $row['my_reaction'] = $mine[(string) $row['id']] ?? null;
        }
        unset($row);

        Http::json(['statuses' => $rows]);
    }

    public static function postStatus(): never
    {
        $me = Auth::user();
        $body = Http::body();
        $text = Http::requireString($body, 'body', 140);
        $bg = (string) ($body['bg'] ?? 'gold');
        if (!in_array($bg, ['gold', 'slate', 'ink'], true)) {
            $bg = 'gold';
        }

        $row = Db::asUser($me['id'], function (PDO $pdo) use ($me, $text, $bg): array {
            $st = $pdo->prepare(
                'insert into statuses (user_id, body, bg) values (:user, :body, :bg)
                 returning id, user_id, body, bg, created_at, expires_at'
            );
            $st->execute([':user' => $me['id'], ':body' => $text, ':bg' => $bg]);
            return $st->fetch() ?: [];
        });

        Http::json(['status' => $row], 201);
    }

    public static function deleteStatus(string $statusId): never
    {
        $me = Auth::user();
        Db::asUser($me['id'], function (PDO $pdo) use ($statusId): void {
            $st = $pdo->prepare('delete from statuses where id = :id');
            $st->execute([':id' => $statusId]);
            if ($st->rowCount() === 0) {
                Http::error(404, 'not_found', 'الحالة دي مش موجودة');
            }
        });
        Http::json(['ok' => true]);
    }

    /** Records that the signed-in person saw this status. Once per viewer. */
    public static function markViewed(string $statusId): never
    {
        $me = Auth::user();
        $ownerId = Db::asUser($me['id'], function (PDO $pdo) use ($statusId): ?string {
            // Row level security decides whether this person may see the status at all.
            $st = $pdo->prepare('select user_id from statuses where id = :id and expires_at > now()');
            $st->execute([':id' => $statusId]);
            $owner = $st->fetchColumn();
            return $owner === false ? null : (string) $owner;
        });

        if ($ownerId === null) {
            Http::error(404, 'not_found', 'الحالة دي مش موجودة أو انتهت');
        }
        if ($ownerId === $me['id']) {
            Http::json(['ok' => true, 'own' => true]);
        }

        Db::asOwner(function (PDO $pdo) use ($statusId, $me): void {
            $st = $pdo->prepare('insert into status_views (status_id, viewer_id) values (:status, :viewer)
                                 on conflict (status_id, viewer_id) do nothing');
            $st->execute([':status' => $statusId, ':viewer' => $me['id']]);
        });

        Http::json(['ok' => true]);
    }

    /** Who saw a status. The owner only: anybody else gets a 403. */
    public static function viewers(string $statusId): never
    {
        $me = Auth::user();
        $ownerId = Db::asUser($me['id'], function (PDO $pdo) use ($statusId): ?string {
            $st = $pdo->prepare('select user_id from statuses where id = :id');
            $st->execute([':id' => $statusId]);
            $owner = $st->fetchColumn();
            return $owner === false ? null : (string) $owner;
        });

        if ($ownerId === null) {
            Http::error(404, 'not_found', 'الحالة دي مش موجودة');
        }
        if ($ownerId !== $me['id']) {
            Http::error(403, 'not_owner', 'المشاهدين بيشوفهم صاحب الحالة بس');
        }

        $rows = Db::asOwner(function (PDO $pdo) use ($statusId): array {
            $st = $pdo->prepare(
                'select v.viewer_id, v.viewed_at, p.display_name, p.avatar_path,
                        (select r.emoji from status_reactions r
                          where r.status_id = v.status_id and r.user_id = v.viewer_id) as reaction
                 from status_views v join profiles p on p.id = v.viewer_id
                 where v.status_id = :status
                 order by v.viewed_at desc
                 limit 200'
            );
            $st->execute([':status' => $statusId]);
            return $st->fetchAll();
        });

        foreach ($rows as &$row) {
            $row['avatar_url'] = Storage::signedUrl($row['avatar_path']);
        }
        unset($row);

        Http::json(['views' => $rows, 'count' => count($rows)]);
    }

    /** The emoji a status can carry. Kept small so nobody can store junk here. */
    private const STATUS_EMOJI = ["\u{2764}\u{FE0F}", "\u{1F602}", "\u{1F62E}", "\u{1F622}", "\u{1F44F}", "\u{1F525}"];

    /** One reaction per person per status. Reacting again with the same emoji replaces it. */
    public static function reactToStatus(string $statusId): never
    {
        $me = Auth::user();
        $body = Http::body();
        $emoji = trim((string) ($body['emoji'] ?? ''));
        if (!in_array($emoji, self::STATUS_EMOJI, true)) {
            Http::error(422, 'bad_emoji', 'التفاعل ده مش متاح');
        }

        $ownerId = Db::asUser($me['id'], function (PDO $pdo) use ($statusId): ?string {
            $st = $pdo->prepare('select user_id from statuses where id = :id and expires_at > now()');
            $st->execute([':id' => $statusId]);
            $owner = $st->fetchColumn();
            return $owner === false ? null : (string) $owner;
        });

        if ($ownerId === null) {
            Http::error(404, 'not_found', 'الحالة دي مش موجودة أو انتهت');
        }
        if ($ownerId === $me['id']) {
            Http::error(422, 'own_status', 'مش بتتفاعل مع حالتك');
        }

        Db::asOwner(function (PDO $pdo) use ($statusId, $me, $emoji): void {
            // Reacting means you saw it.
            $view = $pdo->prepare('insert into status_views (status_id, viewer_id) values (:status, :viewer)
                                   on conflict (status_id, viewer_id) do nothing');
            $view->execute([':status' => $statusId, ':viewer' => $me['id']]);

            $st = $pdo->prepare('insert into status_reactions (status_id, user_id, emoji) values (:status, :user, :emoji)
                                 on conflict (status_id, user_id) do update set emoji = excluded.emoji,
                                   created_at = now()');
            $st->execute([':status' => $statusId, ':user' => $me['id'], ':emoji' => $emoji]);
        });

        Http::json(['ok' => true, 'emoji' => $emoji]);
    }

    /** Takes my reaction off a status. */
    public static function unreactToStatus(string $statusId): never
    {
        $me = Auth::user();
        Db::asOwner(function (PDO $pdo) use ($statusId, $me): void {
            $st = $pdo->prepare('delete from status_reactions where status_id = :status and user_id = :user');
            $st->execute([':status' => $statusId, ':user' => $me['id']]);
        });
        Http::json(['ok' => true]);
    }

    public static function calls(): never
    {
        $me = Auth::user();
        $rows = Db::asUser($me['id'], function (PDO $pdo) use ($me): array {
            $st = $pdo->prepare(
                'select c.id, c.caller_id, c.callee_id, c.conversation_id, c.outcome, c.started_at, c.duration_seconds,
                        caller.display_name as caller_name, callee.display_name as callee_name
                 from calls c
                 left join profiles caller on caller.id = c.caller_id
                 left join profiles callee on callee.id = c.callee_id
                 where c.caller_id = :me or c.callee_id = :me2
                 order by c.started_at desc
                 limit 100'
            );
            $st->execute([':me' => $me['id'], ':me2' => $me['id']]);
            return $st->fetchAll();
        });

        Http::json(['calls' => $rows]);
    }

    public static function logCall(): never
    {
        $me = Auth::user();
        $body = Http::body();
        $callee = isset($body['callee_id']) ? (string) $body['callee_id'] : null;
        $conversation = isset($body['conversation_id']) ? (string) $body['conversation_id'] : null;
        $outcome = (string) ($body['outcome'] ?? 'unavailable');
        if (!in_array($outcome, ['unavailable', 'missed', 'answered', 'declined'], true)) {
            $outcome = 'unavailable';
        }

        $row = Db::asUser($me['id'], function (PDO $pdo) use ($me, $callee, $conversation, $outcome): array {
            $st = $pdo->prepare(
                'insert into calls (caller_id, callee_id, conversation_id, outcome)
                 values (:caller, :callee, :conv, :outcome)
                 returning id, caller_id, callee_id, conversation_id, outcome, started_at, duration_seconds'
            );
            $st->execute([
                ':caller' => $me['id'],
                ':callee' => $callee,
                ':conv' => $conversation,
                ':outcome' => $outcome,
            ]);
            return $st->fetch() ?: [];
        });

        Http::json(['call' => $row], 201);
    }
}
