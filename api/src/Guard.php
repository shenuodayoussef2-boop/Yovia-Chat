<?php
declare(strict_types=1);

/** Membership checks the API makes before touching a conversation. */
final class Guard
{
    /** Refuses to carry a message when a block exists between me and the other side. */
    public static function notBlocked(PDO $pdo, string $conversationId, string $meId): void
    {
        $st = $pdo->prepare(
            'select 1 from members m
             where m.conversation_id = :conv and m.user_id <> :me
               and public.blocked_between(m.user_id, :me2)
             limit 1'
        );
        $st->execute([':conv' => $conversationId, ':me' => $meId, ':me2' => $meId]);
        if ($st->fetchColumn() !== false) {
            Http::error(403, 'blocked', 'مش هتقدر تبعت في المحادثة دي');
        }
    }

    /** 404 unless the signed-in user is in this conversation. */
    public static function member(PDO $pdo, string $conversationId): void
    {
        $st = $pdo->prepare('select public.is_member(:conv) as ok');
        $st->execute([':conv' => $conversationId]);
        if (!self::truthy($st->fetchColumn())) {
            Http::error(404, 'not_found', 'المحادثة دي مش موجودة عندك');
        }
    }

    /** 403 unless the signed-in user is an admin of this conversation. */
    public static function admin(PDO $pdo, string $conversationId): void
    {
        $st = $pdo->prepare('select public.is_admin(:conv) as ok');
        $st->execute([':conv' => $conversationId]);
        if (!self::truthy($st->fetchColumn())) {
            Http::error(403, 'forbidden', 'ده شغل الأدمن بس');
        }
    }

    private static function truthy(mixed $value): bool
    {
        return $value === true || $value === 't' || $value === '1' || $value === 1;
    }
}
