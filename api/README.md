# Yovia Chat API (PHP)

الباك إند الأساسي للتطبيق، مكتوب PHP 8.3 خالص من غير أي framework ولا composer. بيتكلم مع قاعدة Supabase مباشرة.

## إزاي تشغله على جهازك

```bash
cd api
cp .env.example .env      # بعدين املا القيم
php -S 127.0.0.1:8080 -t public public/index.php
curl http://127.0.0.1:8080/api/health
```

لازم يكون عندك امتداد `pdo_pgsql` في PHP. لو بتستخدم Docker:

```bash
docker build -t yovia-api ./api
docker run -p 8080:80 --env-file api/.env yovia-api
```

## الإعدادات (api/.env)

| المتغير | إيه هو |
|---|---|
| `APP_JWT_SECRET` | سر طويل عشوائي، بيتعمل بيه توكن الدخول |
| `DB_DSN` | اتصال Postgres من Supabase: `pgsql:host=db.<ref>.supabase.co;port=5432;dbname=postgres;sslmode=require` |
| `DB_USER` / `DB_PASSWORD` | مستخدم قاعدة البيانات والباسورد |
| `SUPABASE_URL` / `SUPABASE_SERVICE_ROLE_KEY` | لرفع الصور وعمل لينكات مؤقتة ليها |
| `APP_DEBUG` | `true` بيوري رسالة الخطأ الحقيقية، سيبه `false` في الإنتاج |

`api/.env` **مش بيتعمل له commit أبداً**. مفتاح `service_role` بيفضل على السيرفر بس.

## الأمان إزاي شغال

كل طلب لمستخدم مسجل بيدخل في transaction بيغيّر الدور لـ `authenticated` وبيحط الـ JWT claims، فسياسات RLS اللي في `supabase/schema.sql` بتتحكم في الطلب ده زي أي عميل تاني. يعني حتى لو فيه bug في كود PHP، قاعدة البيانات نفسها مش هتسمح لحد يقرا محادثة مش بتاعته أو يبعت باسم حد تاني.

الاتصال المباشر (owner) بيتستخدم في تلات حالات بس: إنشاء الحساب، ردود يوفيا، ورفع الصور.

## المسارات

| المسار | بيعمل إيه |
|---|---|
| `POST /api/auth/register` | حساب جديد: `phone`, `password`, `display_name` |
| `POST /api/auth/login` | دخول: `phone`, `password` → توكن |
| `GET /api/me` · `PATCH /api/me` | بروفايل المستخدم |
| `GET /api/users?q=` | بحث عن ناس بالاسم أو الرقم |
| `GET /api/chats` | المحادثات + آخر رسالة + عدد غير المقروء |
| `POST /api/chats/direct` | `user_id` → محادثة مباشرة (أو الموجودة) |
| `POST /api/chats/group` | `title`, `member_ids` → جروب |
| `GET /api/chats/{id}` | المحادثة + الأعضاء + هل إنت أدمن |
| `POST /api/chats/{id}/read` | تعليم كمقروء |
| `POST /api/chats/{id}/members` · `DELETE .../members/{uid}` | إضافة عضو (أدمن) / خروج أو إزالة |
| `GET /api/chats/{id}/messages?before=&limit=` | الرسايل |
| `POST /api/chats/{id}/messages` | إرسال: `body` و/أو `image_path` |
| `POST /api/chats/{id}/images` | رفع صورة (multipart `file`) وإرسالها |
| `GET /api/statuses` · `POST /api/statuses` · `DELETE /api/statuses/{id}` | الحالات |
| `GET /api/calls` · `POST /api/calls` | سجل المكالمات |
| `GET /api/push/key` | المفتاح العام لـ VAPID (بدون تسجيل دخول) |
| `POST /api/push/subscribe` · `DELETE /api/push/subscribe` | تسجيل/إلغاء اشتراك إشعارات المتصفح |
| `POST /api/push/test` | يبعت تنبيه تجريبي لأجهزتك |

كل المسارات ما عدا `health` و`register` و`login` محتاجة `Authorization: Bearer <token>`.

## ردود يوفيا

`src/Assistant.php` فيه ردود جاهزة (مش موديل ذكاء اصطناعي) عشان المحادثة المباشرة مع يوفيا تشتغل من الأول للآخر. بيتكتبوا باتصال الـ owner لأن RLS بيمنع أي عميل يبعت باسم يوفيا. لما نوصّل موديل حقيقي، الدالة `reply()` بس هي اللي تتغير.

## الإشعارات (Web Push)

1. ولّد المفاتيح: `php api/bin/vapid-keys.php` وحط التلات سطور في `api/.env` (أو متغيرات البيئة على Render).
2. شغّل `supabase/003_push.sql` في نفس مشروع Supabase.
3. الاشتراك بيتم من التطبيق نفسه بعد تسجيل الدخول (المتصفح بيطلب الإذن مرة واحدة).

الإشعار بيتبعت فاضي (تنبيه بس) والـ service worker بيسأل الـ API مين اللي كتب، عشان مفيش تشفير رسايل في PHP. اللي اتبعت فعلاً: التوقيع ES256 والاشتراك؛ إرسال إشعار حقيقي على جهاز لسه ما اتجربش من عندنا.

## اللي لسه ناقص

- مفيش شاشات متوصلة بالـ API ده لحد دلوقتي؛ الواجهة الحالية لسه بتشتغل على localStorage.
- مفيش SMS حقيقي، الدخول بالرقم والباسورد بس.
