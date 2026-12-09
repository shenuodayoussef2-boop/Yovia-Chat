<?php
declare(strict_types=1);

/** JSON in, JSON out, CORS, and the error shape the app expects. */
final class Http
{
    public static function cors(): void
    {
        $origin = Config::get('CORS_ORIGIN', '*');
        header('Access-Control-Allow-Origin: ' . $origin);
        header('Vary: Origin');
        header('Access-Control-Allow-Headers: Authorization, Content-Type');
        header('Access-Control-Allow-Methods: GET, POST, PATCH, DELETE, OPTIONS');
        header('Access-Control-Max-Age: 86400');
    }

    public static function json(mixed $data, int $status = 200): never
    {
        http_response_code($status);
        header('Content-Type: application/json; charset=utf-8');
        echo json_encode($data, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
        exit;
    }

    public static function error(int $status, string $code, string $message, array $extra = []): never
    {
        self::json(['error' => ['code' => $code, 'message' => ErrorText::say($message)] + $extra], $status);
    }

    /** Request body as an array; JSON first, form fields as a fallback. */
    public static function body(): array
    {
        $raw = file_get_contents('php://input') ?: '';
        if ($raw !== '') {
            $decoded = json_decode($raw, true);
            if (is_array($decoded)) {
                return $decoded;
            }
        }
        return $_POST;
    }

    public static function query(string $key, ?string $default = null): ?string
    {
        $value = $_GET[$key] ?? null;
        if ($value === null || $value === '') {
            return $default;
        }
        return is_string($value) ? $value : $default;
    }

    public static function requireString(array $body, string $key, int $max = 4000): string
    {
        $value = $body[$key] ?? null;
        if (!is_string($value) || trim($value) === '') {
            self::error(422, 'missing_field', 'ناقص: ' . $key);
        }
        $value = trim($value);
        if (mb_strlen($value) > $max) {
            self::error(422, 'too_long', 'طويل أوي: ' . $key);
        }
        return $value;
    }
}
