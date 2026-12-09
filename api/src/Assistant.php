<?php
declare(strict_types=1);

/**
 * Yovia, the assistant contact.
 *
 * The replies here are canned placeholders so the direct chat with Yovia works
 * end to end today. They are written with the owner connection because the RLS
 * policies stop any browser client from posting as Yovia. Swap reply() for a
 * real model call later; nothing else in the app has to change.
 */
final class Assistant
{
    public static function id(): string
    {
        return Config::get('YOVIA_USER_ID', '00000000-0000-4000-8000-000000000001');
    }

    public static function isDirectWithYovia(PDO $pdo, string $conversationId): bool
    {
        $st = $pdo->prepare(
            "select 1 from conversations c
             where c.id = :conv and c.kind = 'direct'
               and exists (select 1 from members m where m.conversation_id = c.id and m.user_id = :yovia)"
        );
        $st->execute([':conv' => $conversationId, ':yovia' => self::id()]);
        return $st->fetchColumn() !== false;
    }

    public static function reply(string $text): string
    {
        $t = mb_strtolower(trim($text));
        $rules = [
            ['/(سلام|اهلا|أهلا|هاي|هلا|صباح|مساء)/u', 'أهلاً بيك 👋 أنا يوفيا. اسألني عن أي حاجة في التطبيق أو قولي عايز تعمل إيه.'],
            ['/(مين انت|مين أنت|انت مين|اسمك)/u', 'أنا يوفيا، المساعد بتاعك في يوفيا شات. بتابع محادثاتك وأفكرك باللي محتاج تفتكره.'],
            ['/(ازيك|إزيك|عامل ايه|أخبارك|اخبارك)/u', 'تمام والحمد لله. إنت عامل إيه؟ محتاج حاجة؟'],
            ['/(شكرا|شكراً|تسلم|متشكر)/u', 'العفو 🙏'],
            ['/(مكالمات|مكالمة|كول)/u', 'المكالمات لسه مش متوصلة بخط صوتي حقيقي، السجل بس هو اللي شغال دلوقتي.'],
            ['/(جروب|مجموعة)/u', 'تعمل جروب من زر + في قايمة المحادثات، وتقدر تضيف أعضاء وتغيّر اسم الجروب وصورته.'],
        ];
        foreach ($rules as [$pattern, $answer]) {
            if (preg_match($pattern, $t) === 1) {
                return $answer;
            }
        }
        return 'وصلتني رسالتك. الردود دي تجريبية دلوقتي، ولما نوصّل الموديل هبقى أرد عليك بجد.';
    }

    /** Store Yovia's reply when the conversation is the direct chat with her. */
    public static function maybeReply(PDO $pdo, string $conversationId, string $senderId, string $text): ?array
    {
        if ($senderId === self::id() || !self::isDirectWithYovia($pdo, $conversationId)) {
            return null;
        }
        $body = self::reply($text);
        $st = $pdo->prepare(
            'insert into messages (conversation_id, sender_id, body) values (:conv, :sender, :body)
             returning id, conversation_id, sender_id, body, image_path, created_at'
        );
        $st->execute([':conv' => $conversationId, ':sender' => self::id(), ':body' => $body]);
        $row = $st->fetch();
        if ($row === false) {
            return null;
        }
        // Yovia answers as the message lands, so the sender's tick must not stay
        // on one: the assistant counts as having received it and read it.
        $ack = $pdo->prepare(
            'update members set last_delivered_at = now(), last_read_at = now(), read_shared_at = now()
             where conversation_id = :conv and user_id = :yovia'
        );
        $ack->execute([':conv' => $conversationId, ':yovia' => self::id()]);
        $row['sender_name'] = 'يوفيا';
        $row['is_assistant'] = true;
        return $row;
    }
}
