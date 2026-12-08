<?php
declare(strict_types=1);

/**
 * Postgres access.
 *
 * The API talks to the Supabase Postgres database directly. Every request that
 * belongs to a signed-in user runs inside a transaction that switches to the
 * `authenticated` role and sets the JWT claims, so the row level security
 * policies in supabase/schema.sql apply to the API too, exactly as they would
 * to a browser client. Only sign-up, Yovia's own replies and storage use the
 * owner connection.
 */
final class Db
{
    private static ?PDO $pdo = null;

    public static function pdo(): PDO
    {
        if (self::$pdo instanceof PDO) {
            return self::$pdo;
        }
        self::$pdo = new PDO(Config::need('DB_DSN'), Config::get('DB_USER', 'postgres'), Config::get('DB_PASSWORD', ''), [
            PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
            PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
            PDO::ATTR_EMULATE_PREPARES => false,
        ]);
        return self::$pdo;
    }

    /** Run $fn as the signed-in user, with RLS enforced. */
    public static function asUser(string $userId, callable $fn): mixed
    {
        $pdo = self::pdo();
        if ($pdo->inTransaction()) {
            return $fn($pdo);
        }
        $pdo->beginTransaction();
        try {
            $pdo->exec('set local role authenticated');
            $claims = json_encode(['sub' => $userId, 'role' => 'authenticated'], JSON_THROW_ON_ERROR);
            $pdo->exec('set local request.jwt.claims = ' . $pdo->quote($claims));
            $result = $fn($pdo);
            $pdo->commit();
            return $result;
        } catch (Throwable $e) {
            if ($pdo->inTransaction()) {
                $pdo->rollBack();
            }
            throw $e;
        }
    }

    /** Run $fn with the owner connection (bypasses RLS). Keep this rare. */
    public static function asOwner(callable $fn): mixed
    {
        $pdo = self::pdo();
        if ($pdo->inTransaction()) {
            return $fn($pdo);
        }
        $pdo->beginTransaction();
        try {
            $result = $fn($pdo);
            $pdo->commit();
            return $result;
        } catch (Throwable $e) {
            if ($pdo->inTransaction()) {
                $pdo->rollBack();
            }
            throw $e;
        }
    }
}
