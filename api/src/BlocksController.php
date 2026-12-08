<?php
declare(strict_types=1);

/** Blocking a person: their messages, calls and statuses stop reaching me. */
final class BlocksController
{
    public static function index(): never
    {
        $me = Auth::user();
        $ids = Db::asOwner(function (PDO $pdo) use ($me): array {
            $st = $pdo->prepare('select blocked_id from blocks where blocker_id = :me');
            $st->execute([':me' => $me['id']]);
            return array_map(static fn ($v): string => (string) $v, $st->fetchAll(PDO::FETCH_COLUMN));
        });
        Http::json(['blocked' => $ids]);
    }

    public static function block(string $userId): never
    {
        $me = Auth::user();
        if ($userId === $me['id']) {
            Http::error(422, 'self_block', 'مش هتقدر تحظر نفسك');
        }
        Db::asOwner(function (PDO $pdo) use ($me, $userId): void {
            $st = $pdo->prepare('insert into blocks (blocker_id, blocked_id) values (:me, :other)
                                 on conflict do nothing');
            $st->execute([':me' => $me['id'], ':other' => $userId]);
        });
        Http::json(['blocked' => true]);
    }

    public static function unblock(string $userId): never
    {
        $me = Auth::user();
        Db::asOwner(function (PDO $pdo) use ($me, $userId): void {
            $st = $pdo->prepare('delete from blocks where blocker_id = :me and blocked_id = :other');
            $st->execute([':me' => $me['id'], ':other' => $userId]);
        });
        Http::json(['blocked' => false]);
    }
}
