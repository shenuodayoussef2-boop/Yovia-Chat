<?php
declare(strict_types=1);

/**
 * Yovia Chat API: one entry point, no framework.
 *
 * Local run:  php -S 127.0.0.1:8080 -t api/public api/public/index.php
 * Production: Apache with public/ as the document root (see Dockerfile).
 */

require __DIR__ . '/../src/bootstrap.php';

Config::load();
Http::cors();

$method = strtoupper($_SERVER['REQUEST_METHOD'] ?? 'GET');
$path = (string) (parse_url($_SERVER['REQUEST_URI'] ?? '/', PHP_URL_PATH) ?: '/');

// Strip the folder the app is served from, if any.
$script = str_replace('\\', '/', (string) ($_SERVER['SCRIPT_NAME'] ?? ''));
$base = rtrim(str_replace('/index.php', '', $script), '/');
if ($base !== '' && str_starts_with($path, $base)) {
    $path = substr($path, strlen($base));
}
$path = '/' . trim($path, '/');

if ($method === 'OPTIONS') {
    http_response_code(204);
    exit;
}

$routes = [
    ['GET',    '#^/api/health$#',                                    'MiscController::health'],
    ['POST',   '#^/api/auth/register$#',                             'AuthController::register'],
    ['POST',   '#^/api/auth/login$#',                                'AuthController::login'],
    ['POST',   '#^/api/auth/set-password$#',                         'AuthController::setPassword'],
    ['POST',   '#^/api/auth/change-password$#',                      'AuthController::changePassword'],
    ['POST',   '#^/api/auth/recover$#',                              'AuthController::recover'],
    ['POST',   '#^/api/auth/restore$#',                              'AuthController::restoreAccount'],
    ['DELETE', '#^/api/me$#',                                        'AuthController::deleteAccount'],
    ['GET',    '#^/api/trash$#',                                     'TrashController::index'],
    ['POST',   '#^/api/trash/restore$#',                             'TrashController::restore'],
    ['DELETE', '#^/api/chats/([0-9a-fA-F-]{36})$#',                  'ChatsController::destroy'],
    ['GET',    '#^/api/me$#',                                        'AuthController::me'],
    ['PATCH',  '#^/api/me$#',                                        'AuthController::update'],
    ['GET',    '#^/api/users$#',                                     'MiscController::users'],
    ['GET',    '#^/api/chats$#',                                     'ChatsController::index'],
    ['POST',   '#^/api/chats/direct$#',                              'ChatsController::direct'],
    ['POST',   '#^/api/chats/group$#',                               'ChatsController::group'],
    ['GET',    '#^/api/chats/([0-9a-fA-F-]{36})$#',                  'ChatsController::show'],
    ['POST',   '#^/api/chats/([0-9a-fA-F-]{36})/read$#',             'ChatsController::read'],
    ['POST',   '#^/api/chats/([0-9a-fA-F-]{36})/typing$#',           'ChatsController::typing'],
    ['GET',    '#^/api/chats/([0-9a-fA-F-]{36})/typing$#',           'ChatsController::typingPeers'],
    ['POST',   '#^/api/chats/([0-9a-fA-F-]{36})/mute$#',             'ChatsController::mute'],
    ['POST',   '#^/api/chats/([0-9a-fA-F-]{36})/archive$#',          'ChatsController::archive'],
    ['GET',    '#^/api/blocks$#',                                   'BlocksController::index'],
    ['POST',   '#^/api/users/([0-9a-fA-F-]{36})/block$#',           'BlocksController::block'],
    ['DELETE', '#^/api/users/([0-9a-fA-F-]{36})/block$#',           'BlocksController::unblock'],
    ['POST',   '#^/api/chats/([0-9a-fA-F-]{36})/members$#',          'ChatsController::addMember'],
    ['POST',   '#^/api/chats/([0-9a-fA-F-]{36})/settings$#',         'ChatsController::settings'],
    ['GET',    '#^/api/chats/([0-9a-fA-F-]{36})/invite$#',           'ChatsController::invite'],
    ['POST',   '#^/api/chats/([0-9a-fA-F-]{36})/invite/reset$#',     'ChatsController::inviteReset'],
    ['POST',   '#^/api/chats/([0-9a-fA-F-]{36})/leave$#',            'ChatsController::leave'],
    ['GET',    '#^/api/invites/([0-9a-f]{24})$#',                    'ChatsController::invitePreview'],
    ['POST',   '#^/api/invites/([0-9a-f]{24})/join$#',               'ChatsController::inviteJoin'],
    ['DELETE', '#^/api/chats/([0-9a-fA-F-]{36})/members/([0-9a-fA-F-]{36})$#', 'ChatsController::removeMember'],
    ['DELETE', '#^/api/chats/([0-9a-fA-F-]{36})/messages/([0-9a-fA-F-]{36})$#', 'MessagesController::destroy'],
    ['POST',   '#^/api/chats/([0-9a-fA-F-]{36})/clear$#',             'MessagesController::clear'],
    ['GET',    '#^/api/chats/([0-9a-fA-F-]{36})/messages$#',         'MessagesController::index'],
    ['GET',    '#^/api/chats/([0-9a-fA-F-]{36})/search$#',           'MessagesController::search'],
    ['POST',   '#^/api/chats/([0-9a-fA-F-]{36})/messages$#',         'MessagesController::store'],
    ['POST',   '#^/api/chats/([0-9a-fA-F-]{36})/images$#',           'MessagesController::upload'],
    ['POST',   '#^/api/chats/([0-9a-fA-F-]{36})/files$#',            'MessagesController::uploadFile'],
    ['GET',    '#^/api/chats/([0-9a-fA-F-]{36})/history/share$#',    'ChatsController::historyPreview'],
    ['POST',   '#^/api/chats/([0-9a-fA-F-]{36})/history/share$#',    'ChatsController::historyShare'],
    ['POST',   '#^/api/chats/([0-9a-fA-F-]{36})/history/revoke$#',   'ChatsController::historyRevoke'],
    ['GET',    '#^/api/statuses$#',                                  'MiscController::statuses'],
    ['POST',   '#^/api/statuses$#',                                  'MiscController::postStatus'],
    ['POST',   '#^/api/statuses/media$#',                            'MiscController::postStatusMedia'],
    ['DELETE', '#^/api/statuses/([0-9a-fA-F-]{36})$#',               'MiscController::deleteStatus'],
    ['POST',   '#^/api/statuses/([0-9a-fA-F-]{36})/view$#',          'MiscController::markViewed'],
    ['GET',    '#^/api/statuses/([0-9a-fA-F-]{36})/views$#',         'MiscController::viewers'],
    ['POST',   '#^/api/statuses/([0-9a-fA-F-]{36})/react$#',         'MiscController::reactToStatus'],
    ['GET',    '#^/api/stickers$#',                                  'StickersController::index'],
    ['POST',   '#^/api/stickers/packs$#',                            'StickersController::createPack'],
    ['POST',   '#^/api/stickers$#',                                  'StickersController::upload'],
    ['DELETE', '#^/api/stickers/([0-9a-fA-F-]{36})$#',               'StickersController::destroy'],
    ['GET',    '#^/api/gifs/trending$#',                            'GifController::trending'],
    ['GET',    '#^/api/gifs/search$#',                              'GifController::search'],
    ['GET',    '#^/api/gifs/state$#',                               'GifController::state'],
    ['POST',   '#^/api/chats/([0-9a-fA-F-]{36})/gifs$#',            'GifController::send'],
    ['POST',   '#^/api/setup/giphy$#',                              'GifController::setup'],

    ['DELETE', '#^/api/statuses/([0-9a-fA-F-]{36})/react$#',         'MiscController::unreactToStatus'],
    ['GET',    '#^/api/push/key$#',                                  'PushController::key'],
    ['POST',   '#^/api/push/subscribe$#',                            'PushController::subscribe'],
    ['DELETE', '#^/api/push/subscribe$#',                            'PushController::unsubscribe'],
    ['POST',   '#^/api/push/test$#',                                 'PushController::test'],
    ['GET',    '#^/api/calls$#',                                     'MiscController::calls'],
    ['POST',   '#^/api/calls$#',                                     'MiscController::logCall'],
    ['GET',    '#^/api/presence$#',                                  'MiscController::presence'],
    ['GET',    '#^/api/rtc-config$#',                               'MiscController::rtc'],
    ['POST',   '#^/api/calls/signal$#',                              'MiscController::callSignalPost'],
    ['GET',    '#^/api/calls/signal$#',                              'MiscController::callSignalGet'],
    ['POST',   '#^/api/devices/session$#',                           'DevicesController::session'],
    ['GET',    '#^/api/devices$#',                                   'DevicesController::index'],
    ['DELETE', '#^/api/devices/([0-9a-fA-F-]{36})$#',                'DevicesController::revoke'],
    ['POST',   '#^/api/devices/link$#',                              'DevicesController::linkStart'],
    ['GET',    '#^/api/devices/link/([A-Za-z0-9]{4,12})$#',          'DevicesController::linkStatus'],
    ['POST',   '#^/api/devices/link/approve$#',                      'DevicesController::linkApprove'],
];

foreach ($routes as [$routeMethod, $pattern, $handler]) {
    if ($routeMethod !== $method || preg_match($pattern, $path, $matches) !== 1) {
        continue;
    }
    array_shift($matches);
    [$class, $action] = explode('::', $handler);
    try {
        $class::$action(...$matches);
    } catch (PDOException $e) {
        error_log('yovia: db error: ' . $e->getMessage());
        Http::error(500, 'db_error', Config::get('APP_DEBUG') === 'true'
            ? $e->getMessage()
            : 'حصلت مشكلة في قاعدة البيانات، جرب تاني');
    } catch (Throwable $e) {
        error_log('yovia: error: ' . $e->getMessage());
        Http::error(500, 'server_error', Config::get('APP_DEBUG') === 'true'
            ? $e->getMessage()
            : 'حصلت مشكلة، جرب تاني');
    }
    exit;
}

Http::error(404, 'no_route', 'المسار ده مش موجود');
