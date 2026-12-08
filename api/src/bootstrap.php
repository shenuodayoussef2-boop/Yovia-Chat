<?php
declare(strict_types=1);

/** Class autoloading plus the settings file. */
spl_autoload_register(static function (string $class): void {
    $file = __DIR__ . '/' . $class . '.php';
    if (is_readable($file)) {
        require $file;
    }
});

require __DIR__ . '/Config.php';
require __DIR__ . '/Http.php';
