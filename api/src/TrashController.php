<?php
declare(strict_types=1);

/**
 * The 30-day trash. Nothing a person deletes is really gone on the spot: a
 * deleted message, a deleted chat or a deleted account sits here for 30 days
 * and can be put back. Only the purge at the end of that window is final.
 */
final class TrashController
{
    private const DAYS = 30;

    public static function index(): never
    {
        $me = Auth::user();
        self::purge();

        $data = Db::asUser($me['id'], function (PDO $pdo) use ($me): array {
            $messages = $pdo->prepare(
                "select m.id, m.conversation_id, m.body, m.image_path, m.file_name, m.file_mime,
                        coalesce(m.deleted_at, h.created_at) as deleted_at,
                        case when m.deleted_at is not null then 'all' else 'me' end as scope,
                        coalesce(nullif(c.title, ''), other.display_name, 'محادثة') as chat_name
                 from messages m
                 join conversations c on c.id = m.conversation_id
                 join members me on me.conversation_id = c.id and me.user_id = :me
                 left join message_hides h on h.message_id = m.id and h.user_id = :me_hide
                 left join lateral (
                   select p.display_name from members m2 join profiles p on p.id = m2.user_id
                   where m2.conversation_id = c.id and m2.user_id <> :me_other limit 1
                 ) other on true
                 where (m.deleted_at is not null and m.sender_id = :me_sender)
                    or (m.deleted_at is null and h.user_id is not null)
                 order by coalesce(m.deleted_at, h.created_at) desc
                 limit 100"
            );
            $messages->execute([':me' => $me['id'], ':me_hide' => $me['id'],
                                ':me_other' => $me['id'], ':me_sender' => $me['id']]);

            $chats = $pdo->prepare(
                "select c.id, c.kind, c.title, me.deleted_at,
                        coalesce(nullif(c.title, ''), other.display_name, 'محادثة') as chat_name
                 from members me
                 join conversations c on c.id = me.conversation_id
                 left join lateral (
                   select p.display_name from members m2 join profiles p on p.id = m2.user_id
                   where m2.conversation_id = c.id and m2.user_id <> :me_other limit 1
                 ) other on true
                 where me.user_id = :me and me.deleted_at is not null
                 order by me.deleted_at desc
                 limit 100"
            );
            $chats->execute([':me' => $me['id'], ':me_other' => $me['id']]);

            return ['messages' => $messages->fetchAll(), 'chats' => $chats->fetchAll()];
        });

        foreach ($data['messages'] as &$row) {
            $row['kind'] = 'message';
            $row['preview'] = trim((string) $row['body']);
            if ($row['preview'] === '') {
                $row['preview'] = $row['file_name'] !== null ? (string) $row['file_name'] : ($row['image_path'] !== null ? 'صورة' : '');
            }
            unset($row['body'], $row['image_path']);
        }
        unset($row);

        foreach ($data['chats'] as &$row) {
            $row['kind'] = 'chat';
        }
        unset($row);

        Http::json([
            'messages' => $data['messages'],
            'chats' => $data['chats'],
            'days' => self::DAYS,
        ]);
    }

    /** Put one thing back: a message or a whole chat. */
    public static function restore(): never
    {
        $me = Auth::user();
        $body = Http::body();
        $kind = (string) ($body['kind'] ?? '');
        $id = (string) ($body['id'] ?? '');
        if (!preg_match('/^[0-9a-fA-F-]{36}$/', $id)) {
            Http::error(422, 'bad_id', 'مفيش حاجة بالمعرف ده');
        }

        // Owner connection: the row level policies on messages only allow touching a
        // live message. The WHERE clause below is what proves the caller may restore
        // this row, so the ownership check stays inside the statement itself.
        $ok = Db::asOwner(function (PDO $pdo) use ($me, $kind, $id): bool {
            if ($kind === 'message') {
                // Deleted for me only: the message itself was never touched, so
                // putting it back just lifts my personal hide.
                $st = $pdo->prepare('delete from message_hides where user_id = :me and message_id = :id');
                $st->execute([':id' => $id, ':me' => $me['id']]);
                if ($st->rowCount() > 0) {
                    return true;
                }
                $st = $pdo->prepare('update messages set deleted_at = null
                                     where id = :id and sender_id = :me and deleted_at is not null');
                $st->execute([':id' => $id, ':me' => $me['id']]);
                return $st->rowCount() > 0;
            }
            if ($kind === 'chat') {
                $st = $pdo->prepare('update members set deleted_at = null
                                     where conversation_id = :id and user_id = :me and deleted_at is not null');
                $st->execute([':id' => $id, ':me' => $me['id']]);
                return $st->rowCount() > 0;
            }
            return false;
        });

        if (!$ok) {
            Http::error(404, 'not_found', 'الحاجة دي مش في سلة المحذوفات');
        }
        Http::json(['ok' => true, 'kind' => $kind, 'id' => $id]);
    }

    /**
     * The only irreversible step: everything past 30 days is removed for real,
     * files included. Runs on each visit to the trash, so no cron is needed.
     */
    private static function purge(): void
    {
        Db::asOwner(function (PDO $pdo): void {
            $old = "now() - interval '" . self::DAYS . " days'";

            $files = $pdo->query("select id, image_path, file_path from messages
                                  where deleted_at is not null and deleted_at < $old limit 500")->fetchAll();
            if ($files !== []) {
                $ids = array_map(static fn(array $r): string => (string) $r['id'], $files);
                $in = implode(',', array_fill(0, count($ids), '?'));
                $pdo->prepare("delete from messages where id in ($in)")->execute($ids);
                foreach ($files as $row) {
                    foreach (['image_path', 'file_path'] as $col) {
                        if ($row[$col] !== null && (string) $row[$col] !== '') {
                            Storage::remove((string) $row[$col]);
                        }
                    }
                }
            }

            $pdo->exec("delete from members where deleted_at is not null and deleted_at < $old");
            $pdo->exec("delete from profiles where deleted_at is not null and deleted_at < $old
                        and is_assistant = false");
        });
    }
}
