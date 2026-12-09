<?php
declare(strict_types=1);

/** Health check, people search, statuses, and the call log. */
final class MiscController
{
    /**
     * The ICE servers a call may use. TURN credentials live only in this
     * server's environment, never in the page, and are simply absent when no
     * relay is configured, so calls fall back to STUN.
     */
    public static function rtc(): never
    {
        $servers = [['urls' => ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302']]];
        $url = Config::get('TURN_URL');
        $user = Config::get('TURN_USERNAME');
        $pass = Config::get('TURN_CREDENTIAL');
        if ($url !== null && $user !== null && $pass !== null) {
            $urls = array_values(array_filter(array_map('trim', explode(',', $url))));
            if ($urls) {
                $servers[] = ['urls' => $urls, 'username' => $user, 'credential' => $pass];
            }
        }
        Http::json(['iceServers' => $servers]);
    }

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
    /**
     * Is the other side of this chat around right now? A call shows "ringing"
     * when they are and "connecting" when they are not, so the caller's screen
     * has to ask this while it waits.
     */
    public static function presence(): never
    {
        $me = Auth::user();
        $convId = (string) Http::query('conversation_id');
        if (preg_match('/^[0-9a-fA-F-]{36}$/', $convId) !== 1) {
            Http::error(422, 'bad_id', 'مفيش حاجة بالمعرف ده');
        }

        $data = Db::asOwner(function (PDO $pdo) use ($me, $convId): array {
            $st = $pdo->prepare('select 1 from members where conversation_id = :conv and user_id = :me');
            $st->execute([':conv' => $convId, ':me' => $me['id']]);
            if ($st->fetchColumn() === false) {
                return ['reachable' => false, 'last_seen_at' => null];
            }
            $st = $pdo->prepare(
                "select max(s.last_seen_at) as last_seen_at,
                        bool_or(s.last_seen_at > now() - interval '2 minutes') as reachable
                 from members m
                 left join sessions s on s.user_id = m.user_id
                 where m.conversation_id = :conv and m.user_id <> :me"
            );
            $st->execute([':conv' => $convId, ':me' => $me['id']]);
            $row = $st->fetch();
            $flag = is_array($row) ? ($row['reachable'] ?? null) : null;
            return [
                'reachable' => $flag === true || $flag === 't' || $flag === 1 || $flag === '1',
                'last_seen_at' => is_array($row) ? ($row['last_seen_at'] ?? null) : null,
            ];
        });

        Http::json($data);
    }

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

        // Expired statuses take their files with them, not just the row.
        Db::asOwner(function (PDO $pdo): void {
            $st = $pdo->query("select id, image_path, video_path from statuses
                               where expires_at <= now() and (image_path is not null or video_path is not null)
                               limit 100");
            foreach ($st->fetchAll() as $row) {
                if (!empty($row['image_path'])) { Storage::remove((string) $row['image_path']); }
                if (!empty($row['video_path'])) { Storage::remove((string) $row['video_path']); }
                $del = $pdo->prepare('delete from statuses where id = :id');
                $del->execute([':id' => $row['id']]);
            }
        });

        $rows = Db::asUser($me['id'], function (PDO $pdo) use ($me): array {
            $st = $pdo->prepare(
                'select s.id, s.user_id, s.body, s.bg, s.created_at, s.expires_at,
                        s.image_path, s.video_path, s.media_mime, s.duration_ms,
                        p.display_name, p.avatar_path,
                        case when s.user_id = :me_views then
                          (select count(*) from status_views v where v.status_id = s.id)
                        end as view_count
                 from statuses s join profiles p on p.id = s.user_id
                 where s.expires_at > now()
                   and (s.user_id = :me or public.shares_conversation(s.user_id))
                   and not public.blocked_between(s.user_id, :me_block)
                 order by s.created_at desc
                 limit 100'
            );
            $st->execute([':me' => $me['id'], ':me_views' => $me['id'], ':me_block' => $me['id']]);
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
            $row['image_url'] = Storage::signedUrl($row['image_path'] ?? null, 3600);
            $row['video_url'] = Storage::signedUrl($row['video_path'] ?? null, 3600);
            $row['duration_ms'] = $row['duration_ms'] === null ? null : (int) $row['duration_ms'];
            unset($row['image_path'], $row['video_path']);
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
        $paths = Db::asUser($me['id'], function (PDO $pdo) use ($statusId): ?array {
            $st = $pdo->prepare('select image_path, video_path from statuses where id = :id');
            $st->execute([':id' => $statusId]);
            $row = $st->fetch();
            if ($row === false) {
                return null;
            }
            $del = $pdo->prepare('delete from statuses where id = :id');
            $del->execute([':id' => $statusId]);
            return $row;
        });

        if ($paths === null) {
            Http::error(404, 'not_found', 'الحالة دي مش موجودة');
        }
        if (!empty($paths['image_path'])) { Storage::remove((string) $paths['image_path']); }
        if (!empty($paths['video_path'])) { Storage::remove((string) $paths['video_path']); }

        Http::json(['ok' => true]);
    }

    /** Reads the duration out of an mp4/mov header. Null when it cannot be read. */
    private static function mp4DurationMs(string $bytes): ?int
    {
        $pos = strpos($bytes, 'mvhd');
        if ($pos === false || strlen($bytes) < $pos + 36) {
            return null;
        }
        $version = ord($bytes[$pos + 4]);
        if ($version === 1) {
            $timescale = unpack('N', substr($bytes, $pos + 24, 4))[1] ?? 0;
            $hi = unpack('N', substr($bytes, $pos + 28, 4))[1] ?? 0;
            $lo = unpack('N', substr($bytes, $pos + 32, 4))[1] ?? 0;
            $duration = $hi * 4294967296 + $lo;
        } else {
            $timescale = unpack('N', substr($bytes, $pos + 16, 4))[1] ?? 0;
            $duration = unpack('N', substr($bytes, $pos + 20, 4))[1] ?? 0;
        }
        if (!$timescale) {
            return null;
        }
        return (int) round($duration * 1000 / $timescale);
    }

    /** Posts a status that is a photo or a short video. */
    public static function postStatusMedia(): never
    {
        $me = Auth::user();
        if (!isset($_FILES['file']) || !is_array($_FILES['file']) || ($_FILES['file']['error'] ?? UPLOAD_ERR_NO_FILE) !== UPLOAD_ERR_OK) {
            Http::error(422, 'no_file', 'مفيش ملف مرفوع');
        }
        $file = $_FILES['file'];
        $kind = (string) ($_POST['kind'] ?? '');
        $caption = trim((string) ($_POST['body'] ?? ''));
        if (mb_strlen($caption) > 140) {
            Http::error(422, 'too_long', 'الكلام أطول من 140 حرف');
        }

        $tmp = (string) $file['tmp_name'];
        $size = (int) $file['size'];
        $path = 'statuses/' . $me['id'] . '/' . bin2hex(random_bytes(10));
        $image = null;
        $video = null;
        $mime = '';
        $duration = null;

        if ($kind === 'image') {
            if ($size > 5 * 1024 * 1024) {
                Http::error(422, 'too_big', 'الصورة أكبر من 5 ميجا');
            }
            $info = @getimagesize($tmp);
            if ($info === false) {
                Http::error(422, 'not_image', 'الملف ده مش صورة');
            }
            $mime = (string) ($info['mime'] ?? 'image/jpeg');
            $ext = match ($mime) {
                'image/png' => 'png',
                'image/webp' => 'webp',
                'image/gif' => 'gif',
                default => 'jpg',
            };
            $path .= '.' . $ext;
            Storage::put($path, (string) file_get_contents($tmp), $mime);
            $image = $path;
        } elseif ($kind === 'video') {
            if ($size > 25 * 1024 * 1024) {
                Http::error(422, 'too_big', 'الفيديو أكبر من 25 ميجا');
            }
            $mime = (string) ($file['type'] ?? '');
            if (!in_array($mime, ['video/mp4', 'video/quicktime'], true)) {
                Http::error(422, 'bad_video', 'الفيديو لازم يكون mp4');
            }
            $bytes = (string) file_get_contents($tmp);
            $duration = self::mp4DurationMs($bytes);
            if ($duration === null) {
                Http::error(422, 'bad_video', 'مش قادر أقرا مدة الفيديو ده، جرب ملف mp4 تاني');
            }
            if ($duration > 30000) {
                Http::error(422, 'too_long_video', 'الفيديو أطول من 30 ثانية');
            }
            $ext = $mime === 'video/quicktime' ? 'mov' : 'mp4';
            $path .= '.' . $ext;
            Storage::put($path, $bytes, $mime);
            $video = $path;
        } else {
            Http::error(422, 'bad_kind', 'نوع الحالة غلط');
        }

        $row = Db::asUser($me['id'], function (PDO $pdo) use ($me, $caption, $image, $video, $mime, $duration): array {
            $st = $pdo->prepare(
                'insert into statuses (user_id, body, bg, image_path, video_path, media_mime, duration_ms)
                 values (:user, :body, :bg, :image, :video, :mime, :duration)
                 returning id, user_id, body, bg, created_at, expires_at, image_path, video_path, media_mime, duration_ms'
            );
            $st->execute([
                ':user' => $me['id'],
                ':body' => $caption,
                ':bg' => 'ink',
                ':image' => $image,
                ':video' => $video,
                ':mime' => $mime,
                ':duration' => $duration,
            ]);
            return $st->fetch() ?: [];
        });

        $row['image_url'] = Storage::signedUrl($row['image_path'] ?? null, 3600);
        $row['video_url'] = Storage::signedUrl($row['video_path'] ?? null, 3600);
        Http::json(['status' => $row], 201);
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

        if ($callee !== null) {
            Db::asUser($me['id'], function (PDO $pdo) use ($me, $callee): void {
                $st = $pdo->prepare('select public.blocked_between(:me, :other)');
                $st->execute([':me' => $me['id'], ':other' => $callee]);
                if ($st->fetchColumn() === true) {
                    Http::error(403, 'blocked', 'مش هتقدر تكلم الشخص ده');
                }
            });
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
