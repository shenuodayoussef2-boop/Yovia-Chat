<?php
declare(strict_types=1);

/** Membership checks the API makes before touching a conversation. */
final class Guard
{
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
