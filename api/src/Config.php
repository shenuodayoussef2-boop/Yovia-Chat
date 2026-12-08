<?php
declare(strict_types=1);

/** Reads settings from api/.env (or real environment variables). */
final class Config
{
    private static array $values = [];

    public static function load(?string $file = null): void
    {
        $file ??= dirname(__DIR__) . '/.env';
        if (!is_readable($file)) {
            return;
        }
        foreach (file($file, FILE_IGNORE_NEW_LINES | FILE_SKIP_EMPTY_LINES) ?: [] as $line) {
            $line = trim($line);
            if ($line === '' || str_starts_with($line, '#') || !str_contains($line, '=')) {
                continue;
            }
            [$key, $value] = explode('=', $line, 2);
            $value = trim($value);
            if (strlen($value) > 1 && ($value[0] === '"' || $value[0] === "'") && $value[-1] === $value[0]) {
                $value = substr($value, 1, -1);
            }
            self::$values[trim($key)] = $value;
        }
    }

    public static function get(string $key, ?string $default = null): ?string
    {
        $value = self::$values[$key] ?? getenv($key);
        if ($value === false || $value === null || $value === '') {
            return $default;
        }
        return (string) $value;
    }

    public static function need(string $key): string
    {
        $value = self::get($key);
        if ($value === null) {
            throw new RuntimeException('setting missing: ' . $key);
        }
        return $value;
    }
}
