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

    /** Small, fast Groq model. Short answers keep one reply cheap on the free tier. */
    private const MODEL = 'llama-3.1-8b-instant';
    private const MAX_TOKENS = 400;

    private const SYSTEM = 'إنت يوفيا، المساعد جوه تطبيق يوفيا شات للمحادثات. '
        . 'ردودك قصيرة وبالمصري، ٣ جمل كتير. جاوب على قد السؤال. '
        . 'عن التطبيق: المحادثات، الحالات، المكالمات، الجروبات، الإشعارات، وأصوات التنبيه. '
        . 'المكالمات لسه مش متوصلة بخط صوتي حقيقي والسجل بس هو الشغال. '
        . 'لو مش متأكد من حاجة قول إنك مش متأكد، ومتخترعش معلومة. '
        . 'متقولش إنك موديل ولا تذكر شركة تانية.';

    /** Ask the model first; fall back to the built-in answers if it is not set up. */
    public static function reply(string $text): string
    {
        $answer = self::askModel($text);
        return $answer ?? self::cannedReply($text);
    }

    private static function askModel(string $text): ?string
    {
        $key = Config::get('GROQ_API_KEY');
        if ($key === null) {
            return null;
        }
        $payload = json_encode([
            'model' => self::MODEL,
            'messages' => [
                ['role' => 'system', 'content' => self::SYSTEM],
                ['role' => 'user', 'content' => mb_substr($text, 0, 1500)],
            ],
            'max_tokens' => self::MAX_TOKENS,
            'temperature' => 0.6,
        ], JSON_UNESCAPED_UNICODE);
        if ($payload === false) {
            return null;
        }
        $ch = curl_init('https://api.groq.com/openai/v1/chat/completions');
        curl_setopt_array($ch, [
            CURLOPT_POST => true,
            CURLOPT_POSTFIELDS => $payload,
            CURLOPT_HTTPHEADER => [
                'Authorization: Bearer ' . $key,
                'Content-Type: application/json',
            ],
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_CONNECTTIMEOUT => 4,
            CURLOPT_TIMEOUT => 9,
        ]);
        $raw = curl_exec($ch);
        $code = (int) curl_getinfo($ch, CURLINFO_HTTP_CODE);
        curl_close($ch);
        if (!is_string($raw) || $code !== 200) {
            error_log('yovia: model reply failed, http ' . $code);
            return null;
        }
        $data = json_decode($raw, true);
        $answer = trim((string) ($data['choices'][0]['message']['content'] ?? ''));
        if ($answer === '') {
            return null;
        }
        return mb_substr($answer, 0, 1200);
    }

    private static function cannedReply(string $text): string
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

    /* Chat's own ceiling on model replies. Counted from the replies already
       stored, so it needs no extra table and cannot drift out of sync. */
    private const PER_MINUTE = 6;
    private const PER_DAY = 120;
    private const GLOBAL_PER_MINUTE = 20;

    private static function withinBudget(PDO $pdo, string $conversationId): bool
    {
        $st = $pdo->prepare(
            "select
               count(*) filter (where created_at > now() - interval '1 minute') as minute_count,
               count(*) filter (where created_at > now() - interval '24 hours') as day_count
             from messages
             where conversation_id = :conv and sender_id = :yovia"
        );
        $st->execute([':conv' => $conversationId, ':yovia' => self::id()]);
        $row = $st->fetch() ?: [];
        if ((int) ($row['minute_count'] ?? 0) >= self::PER_MINUTE) {
            return false;
        }
        if ((int) ($row['day_count'] ?? 0) >= self::PER_DAY) {
            return false;
        }
        $st = $pdo->prepare(
            "select count(*) from messages
             where sender_id = :yovia and created_at > now() - interval '1 minute'"
        );
        $st->execute([':yovia' => self::id()]);
        return (int) $st->fetchColumn() < self::GLOBAL_PER_MINUTE;
    }

    /** Store Yovia's reply when the conversation is the direct chat with her. */
    public static function maybeReply(PDO $pdo, string $conversationId, string $senderId, string $text): ?array
    {
        if ($senderId === self::id() || !self::isDirectWithYovia($pdo, $conversationId)) {
            return null;
        }
        // Spend the model only inside a tight budget: Chat must never be able to
        // drain the quota that keeps Yovia AI answering.
        $body = self::withinBudget($pdo, $conversationId) ? self::reply($text) : self::cannedReply($text);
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
