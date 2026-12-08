<?php
declare(strict_types=1);

/** Push subscription endpoints: the public key, subscribe, unsubscribe, test. */
final class PushController
{
    public static function key(): never
    {
        Http::json(['publicKey' => Push::publicKey()]);
    }

    public static function subscribe(): never
    {
        $me = Auth::user();
        $body = Http::body();
        $endpoint = Http::requireString($body, 'endpoint', 2000);
        $keys = is_array($body['keys'] ?? null) ? $body['keys'] : [];

        Db::asUser($me['id'], function (PDO $pdo) use ($me, $endpoint, $keys): void {
            $st = $pdo->prepare(
                'insert into push_subscriptions (user_id, endpoint, p256dh, auth)
                 values (:user, :endpoint, :p256dh, :auth)
                 on conflict (endpoint) do update
                   set user_id = excluded.user_id,
                       p256dh = excluded.p256dh,
                       auth = excluded.auth,
                       last_seen_at = now()'
            );
            $st->execute([
                ':user' => $me['id'],
                ':endpoint' => $endpoint,
                ':p256dh' => isset($keys['p256dh']) ? (string) $keys['p256dh'] : null,
                ':auth' => isset($keys['auth']) ? (string) $keys['auth'] : null,
            ]);
        });

        Http::json(['ok' => true], 201);
    }

    public static function unsubscribe(): never
    {
        $me = Auth::user();
        $body = Http::body();
        $endpoint = Http::requireString($body, 'endpoint', 2000);

        Db::asUser($me['id'], function (PDO $pdo) use ($endpoint): void {
            $st = $pdo->prepare('delete from push_subscriptions where endpoint = :endpoint');
            $st->execute([':endpoint' => $endpoint]);
        });

        Http::json(['ok' => true]);
    }

    /** Send a tickle to my own devices, so he can check it works. */
    public static function test(): never
    {
        $me = Auth::user();
        $sent = Db::asUser($me['id'], function (PDO $pdo) use ($me): int {
            $st = $pdo->prepare('select endpoint from push_subscriptions where user_id = :user limit 10');
            $st->execute([':user' => $me['id']]);
            $count = 0;
            foreach ($st->fetchAll() as $row) {
                if (Push::send($row)) {
                    $count++;
                }
            }
            return $count;
        });

        Http::json(['sent' => $sent]);
    }
}
