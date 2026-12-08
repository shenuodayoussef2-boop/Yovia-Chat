# خطة التقنية (Stack) — يوفيا شات

## الشكل العام

```
الواجهة (React / Next.js)  ──HTTP──▶  PHP API (الباك إند الأساسي)
                                            │
                                            ▼
                                  Supabase: Postgres + Storage + Realtime
```

- **PHP هو الباك إند الأساسي.** كل حاجة مهمة بتمشي منه: تسجيل الدخول، المستخدمين، المحادثات، الجروبات، الرسايل، الحالات، المكالمات، وردود يوفيا. مكتوب PHP 8.3 خالص من غير framework، فمفيش اعتماد على composer ولا أي حاجة بتتفعّل بفلوس.
- **Supabase** هي قاعدة البيانات والصور. مش بتحتاج سيرفر تظبطه، والخطة المجانية كفاية للبداية.
- **React / Next.js** للواجهة. الواجهة الحالية (HTML/CSS/JS في `index.html`) شغالة ومحفوظة، وNext.js هو الخطوة اللي بعدها لما نبدأ نربط الشاشات بالـ API.
- **Node.js** لما يبقى ليه لازمة حقيقية، زي realtime أو jobs. دلوقتي مفيش داعي: Supabase Realtime موجود وجاهز، والسكيما مفعّلاها.

## ليه PHP هو الأساس

- هو اللي طلبت نركّز عليه.
- PHP على أي استضافة رخيصة أو مجانية بيشتغل من غير تعقيد، ومش محتاج build step.
- الشغل كله على SQL مباشر، فمفيش طبقة زيادة بيننا وبين قاعدة البيانات.

## الاستضافة المجانية (اللي اتأكدنا منه)

| الخدمة | بياخد إيه مجاناً | ملاحظات |
|---|---|---|
| **Render** — Web Service بـ Docker | 750 ساعة تشغيل في الشهر، SSL، دومين `onrender.com` | بيصحى بعد ~50 ثانية كسل لو مفيش زيارات 15 دقيقة. 750 ساعة يعني خدمة واحدة طول الشهر، فمش هنشغل خدمتين مجاناً على نفس الحساب. [docs.render.com/free](https://render.com/docs/free) · [PHP على Render](https://render.com/hosting/php) |
| **Supabase** — Free | قاعدة Postgres + تخزين + Realtime + مصادقة، مشروعين مجاناً | المشروع بيتوقف مؤقتاً لو مفيش نشاط حوالي أسبوع، وبيصحى لوحده. [توقّف المشاريع المجانية](https://supabase.com/docs/guides/platform/free-project-pausing) · [الأسعار](https://supabase.com/pricing) |
| **Vercel** — Hobby | استضافة الواجهة (Next.js) مجاناً مع SSL | خطة Hobby للاستخدام الشخصي مش التجاري حسب شروطهم. [خطة Hobby](https://vercel.com/docs/plans/hobby) |

## حاجات بفلوس أو مش هتنفع

- **Fly.io**: مبقتش بتقدم خطط للعملاء الجداد، بقت دفع حسب الاستخدام. [الخطط المتوقفة](https://docs.fly.io/about/discontinued-plans)
- **Koyeb**: خطة Free Starter اتوقفت في فبراير 2026 حسب تقارير المطورين، الجديد بيبدأ من Pro. [ملخص التسعير](https://hostmath.dev/guides/koyeb-pricing-2026)
- **استضافات PHP المجانية زي InfinityFree**: مفيش عندها `pgsql` أصلاً والاتصال بقاعدة خارجية ممنوع، فمش هتوصل لـ Supabase. [نقاش على منتداهم](https://forum.infinityfree.com/t/pdo-pgsql-outbound-connection-to-external-postgresql-database-fails/120562)

## الخطة بالترتيب

1. **دلوقتي:** السكيما في Supabase (`supabase/schema.sql` + `002_php_auth.sql`) وAPI PHP شغال (`api/`).
2. **بعدها:** ربط الشاشات الحالية بالـ API بدل localStorage، واحدة واحدة، من غير ما نكسر الديمو.
3. **بعدها:** Next.js للواجهة (نفس التصميم الداكن) على Vercel.
4. **بعدها:** ردود يوفيا الحقيقية (موديل) من السيرفر بمفتاح `service_role`.
5. **بعدها:** Node.js لو احتجنا realtime أسرع من Supabase Realtime أو jobs في الخلفية.

## حاجات لسه مش حقيقية (وهنفضل نقولها)

- مفيش SMS حقيقي ولا مكالمات صوتية.
- ردود يوفيا ردود جاهزة، مش موديل.
- الواجهة الحالية مش متوصلة بالـ API لسه.
