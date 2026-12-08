<?php
declare(strict_types=1);

/** Uploads to and signs URLs from the private `chat-images` Supabase bucket. */
final class Storage
{
    private const BUCKET = 'chat-images';

    public static function put(string $path, string $bytes, string $mime): void
    {
        $key = Config::get('SUPABASE_SERVICE_ROLE_KEY');
        if ($key === null) {
            throw new RuntimeException('SUPABASE_SERVICE_ROLE_KEY is not set, so images cannot be uploaded');
        }
        $url = rtrim(Config::need('SUPABASE_URL'), '/') . '/storage/v1/object/' . self::BUCKET . '/' . ltrim($path, '/');
        $ch = curl_init($url);
        curl_setopt_array($ch, [
            CURLOPT_CUSTOMREQUEST => 'POST',
            CURLOPT_POSTFIELDS => $bytes,
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_TIMEOUT => 30,
            CURLOPT_HTTPHEADER => [
                'Authorization: Bearer ' . $key,
                'Content-Type: ' . $mime,
                'x-upsert: true',
            ],
        ]);
        $response = curl_exec($ch);
        $status = (int) curl_getinfo($ch, CURLINFO_HTTP_CODE);
        $error = curl_error($ch);
        curl_close($ch);
        if ($response === false || $status >= 300) {
            throw new RuntimeException('storage upload failed: ' . ($error !== '' ? $error : (string) $response));
        }
    }

    /** Reads a stored object back, for copying one file into a conversation. */
    public static function get(string $path): ?string
    {
        $key = Config::get('SUPABASE_SERVICE_ROLE_KEY');
        $base = rtrim((string) Config::get('SUPABASE_URL', ''), '/');
        if ($key === null || $base === '' || $path === '') {
            return null;
        }
        $ch = curl_init($base . '/storage/v1/object/' . self::BUCKET . '/' . ltrim($path, '/'));
        curl_setopt_array($ch, [
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_TIMEOUT => 30,
            CURLOPT_HTTPHEADER => ['Authorization: Bearer ' . $key],
        ]);
        $bytes = curl_exec($ch);
        $status = (int) curl_getinfo($ch, CURLINFO_HTTP_CODE);
        curl_close($ch);
        if ($bytes === false || $status >= 300) {
            return null;
        }
        return (string) $bytes;
    }

    /** Best-effort delete of a stored image. A missing object is not an error. */
    public static function remove(string $path): void
    {
        $key = Config::get('SUPABASE_SERVICE_ROLE_KEY');
        $base = rtrim((string) Config::get('SUPABASE_URL', ''), '/');
        if ($key === null || $base === '' || $path === '') {
            return;
        }
        $ch = curl_init($base . '/storage/v1/object/' . self::BUCKET . '/' . ltrim($path, '/'));
        curl_setopt_array($ch, [
            CURLOPT_CUSTOMREQUEST => 'DELETE',
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_TIMEOUT => 15,
            CURLOPT_HTTPHEADER => ['Authorization: Bearer ' . $key],
        ]);
        curl_exec($ch);
        curl_close($ch);
    }

    /** A short-lived link the app can show for a private image, or null. */
    public static function signedUrl(?string $path, int $seconds = 3600): ?string
    {
        if ($path === null || $path === '') {
            return null;
        }
        $key = Config::get('SUPABASE_SERVICE_ROLE_KEY');
        $base = rtrim((string) Config::get('SUPABASE_URL', ''), '/');
        if ($key === null || $base === '') {
            return null;   // no storage configured yet: the app shows text only
        }
        $ch = curl_init($base . '/storage/v1/object/sign/' . self::BUCKET . '/' . ltrim($path, '/'));
        curl_setopt_array($ch, [
            CURLOPT_CUSTOMREQUEST => 'POST',
            CURLOPT_POSTFIELDS => json_encode(['expiresIn' => $seconds], JSON_THROW_ON_ERROR),
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_TIMEOUT => 15,
            CURLOPT_HTTPHEADER => [
                'Authorization: Bearer ' . $key,
                'Content-Type: application/json',
            ],
        ]);
        $response = curl_exec($ch);
        $status = (int) curl_getinfo($ch, CURLINFO_HTTP_CODE);
        curl_close($ch);
        if ($response === false || $status >= 300) {
            return null;
        }
        $data = json_decode((string) $response, true);
        $signed = is_array($data) ? ($data['signedURL'] ?? $data['signedUrl'] ?? null) : null;
        return is_string($signed) ? $base . '/storage/v1' . $signed : null;
    }
}
