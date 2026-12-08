<?php
declare(strict_types=1);

/**
 * Generate a VAPID key pair for Web Push.
 *
 *   php api/bin/vapid-keys.php
 *
 * Put the three lines it prints into the API environment (api/.env locally,
 * environment variables on Render). The private key stays server side.
 */

$key = openssl_pkey_new([
    'private_key_type' => OPENSSL_KEYTYPE_EC,
    'curve_name' => 'prime256v1',
]);
if ($key === false) {
    fwrite(STDERR, "could not create a P-256 key: " . openssl_error_string() . "\n");
    exit(1);
}

$details = openssl_pkey_get_details($key);
openssl_pkey_export($key, $pem);

$point = "\x04" . $details['ec']['x'] . $details['ec']['y'];
$public = rtrim(strtr(base64_encode($point), '+/', '-_'), '=');
$private = str_replace("\n", '\n', trim($pem));

echo "VAPID_PUBLIC_KEY=" . $public . "\n";
echo "VAPID_PRIVATE_KEY=" . $private . "\n";
echo "VAPID_SUBJECT=mailto:you@example.com\n";
