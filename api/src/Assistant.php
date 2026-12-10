<?php
declare(strict_types=1);

/**
 * Yovia, the assistant contact.
 *
 * Replies come from a real model: Gemini first (GEMINI_API_KEY), then Groq
 * (GROQ_API_KEY) if that key is set. Messages are written with the owner
 * connection because the RLS policies stop any browser client from posting as
 * Yovia. When no model answers, the reply is a clear error line, never a
 * placeholder that pretends the assistant is in trial mode.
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

    /** الموديل الأساسي جيميني، وجروك خط تاني لو مفتاحه موجود. */
    private const GEMINI_MODELS = ['gemini-3.5-flash-lite', 'gemini-3.5-flash'];
    private const GEMINI_URL = 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions';
    private const GROQ_MODEL = 'llama-3.1-8b-instant';
    private const GROQ_URL = 'https://api.groq.com/openai/v1/chat/completions';
    private const MAX_TOKENS = 400;

    private const SYSTEM = 'إنت يوفيا، المساعد جوه تطبيق يوفيا شات للمحادثات. '
        . 'ردودك قصيرة وبالمصري، ٣ جمل كتير. جاوب على قد السؤال. '
        . 'عن التطبيق: المحادثات، الحالات، المكالمات، الجروبات، الإشعارات، وأصوات التنبيه. '
        . 'المكالمات لسه مش متوصلة بخط صوتي حقيقي والسجل بس هو الشغال. '
        . 'لو مش متأكد من حاجة قول إنك مش متأكد، ومتخترعش معلومة. '
        . 'متقولش إنك موديل ولا تذكر شركة تانية.';

    /** اسأل الموديل؛ لو مفيش رد رجّع رسالة خطأ واضحة للمستخدم. */
    public static function reply(string $text): string
    {
        return self::askModel($text) ?? self::errorReply();
    }

    /** جيميني الأول، وبعده جروك لو مفتاحه موجود. بيرجع null لو الاتنين فشلوا. */
    private static function askModel(string $text): ?string
    {
        $gemini = Config::get('GEMINI_API_KEY');
        if ($gemini !== null) {
            $models = self::GEMINI_MODELS;
            $envModel = Config::get('GEMINI_MODEL');
            if ($envModel !== null) {
                array_unshift($models, $envModel);
            }
            foreach (array_unique($models) as $model) {
                $answer = self::callModel($gemini, self::GEMINI_URL, $model, $text);
                if ($answer !== null) {
                    return $answer;
                }
            }
        }
        $groq = Config::get('GROQ_API_KEY');
        if ($groq !== null) {
            return self::callModel($groq, self::GROQ_URL, self::GROQ_MODEL, $text);
        }
        return null;
    }

    /** نداء واحد بواجهة OpenAI المتوافقة (جيميني وجروك الاتنين بيدعموها). */
    private static function callModel(string $key, string $url, string $model, string $text): ?string
    {
        $payload = json_encode([
            'model' => $model,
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
        $ch = curl_init($url);
        curl_setopt_array($ch, [
            CURLOPT_POST => true,
            CURLOPT_POSTFIELDS => $payload,
            CURLOPT_HTTPHEADER => [
                'Authorization: Bearer ' . $key,
                'Content-Type: application/json',
            ],
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_CONNECTTIMEOUT => 4,
            CURLOPT_TIMEOUT => 15,
        ]);
        $raw = curl_exec($ch);
        $code = (int) curl_getinfo($ch, CURLINFO_HTTP_CODE);
        curl_close($ch);
        if (!is_string($raw) || $code !== 200) {
            error_log('yovia: model reply failed, http ' . $code . ' model=' . $model);
            return null;
        }
        $data = json_decode($raw, true);
        $answer = trim((string) ($data['choices'][0]['message']['content'] ?? ''));
        if ($answer === '') {
            error_log('yovia: model reply empty, model=' . $model);
            return null;
        }
        return mb_substr($answer, 0, 1200);
    }

    /** الموديل مش راد: بنقول للمستخدم كده صريح بدل الردود التجريبية. */
    private static function errorReply(): string
    {
        return 'معلش، مش قادر أوصل للموديل دلوقتي. جرّب تبعت تاني بعد شوية 🙏';
    }

    /** وصلنا حد الردود المسموح في الوقت الحالي. */
    private static function limitReply(): string
    {
        return 'وصلتني رسالتك، بس أنا مشغول شوية دلوقتي. جرّب تبعت تاني بعد دقيقة 🙏';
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
        $body = self::withinBudget($pdo, $conversationId) ? self::reply($text) : self::limitReply();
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
