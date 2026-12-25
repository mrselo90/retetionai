/**
 * The landing page's words, in every language it is published in. The server
 * page picks one, so visitors download only their own language.
 *
 * The texts state how the product behaves. Keep both languages, and the Help
 * page (messages/*.json, "Help"), in step with the code.
 */

/** Before, emphasised, after. */
type Emphasis = [string, string, string];
/** Running text with links in it. */
export type RichText = Array<string | { text: string; href: string }>;

type ChatLine = { side: string; text: string; time: string; tick?: boolean; img?: string };

const en = {
  /** Number format and how a dollar amount is written. */
  numberLocale: 'en-GB',
  money: '${n}',
  nav: {
    tag: 'retention agent',
    links: [
      { href: '#how-it-works', label: 'How it works' },
      { href: '#features', label: 'Features' },
      { href: '#consent', label: 'GDPR' },
      { href: '#pricing', label: 'Pricing' },
      { href: '#faq', label: 'FAQ' },
    ],
    toggleTheme: 'Toggle theme',
    light: 'Light',
    dark: 'Dark',
    login: 'Log in',
    openMenu: 'Open menu',
  },
  install: 'Install on Shopify',
  hero: {
    eyebrow: 'WhatsApp · Post-purchase AI',
    title: [
      'The retention agent ',
      'that pays for itself',
      ' by stopping returns before they happen.',
    ] as Emphasis,
    body: 'Recete is an AI assistant that lives on WhatsApp. It uses your product knowledge to answer questions, send guides, and resolve issues — automatically, before they become support tickets or refunds.',
    howItWorks: 'How it works',
    note: 'Billed through Shopify · cancel anytime · ~15-min setup',
    facts: [
      { k: '3', v: 'automatic check-ins per order' },
      { k: '5', v: 'reply languages' },
      { k: '24/7', v: 'answers on WhatsApp' },
    ],
    tags: ['order #4821 · day 2', 'intent: usage_question', 'return prevented'],
    chat: [
      {
        side: 'in',
        text: 'Hi! My new ceramic pan is sticking — am I doing something wrong?',
        time: '10:42',
      },
      {
        side: 'out',
        text: 'Hey Lena 👋 happy to help. Quick check: are you pre-heating on medium or high?',
        time: '10:42',
        tick: true,
      },
      { side: 'in', text: "Usually high — that's how I did my old non-stick.", time: '10:43' },
      {
        side: 'out',
        img: 'product guide · seasoning',
        text: "Ceramic likes a slow warmup — try medium for 90s, then add fat. Here's the 30s guide.",
        time: '10:43',
        tick: true,
      },
      { side: 'in', text: 'Oh! Trying now. Thanks 🙏', time: '10:44' },
      {
        side: 'out',
        text: "If it still sticks after that, tell me here and I'll get someone from the team.",
        time: '10:44',
        tick: true,
      },
    ] as ChatLine[],
  },
  phone: {
    status: 'online · usually replies instantly',
    demoStatus: 'example',
    today: 'TODAY',
    message: 'Message',
  },
  proof: {
    label: 'Built for Shopify merchants in the UK & EU',
    facts: [
      'Shopify App Store app',
      'Your own WhatsApp number',
      'Consent checked before every message',
      'UK company · data hosted in London',
    ],
  },
  how: {
    eyebrow: 'How it works',
    title: ['Live in fifteen minutes. ', 'No agency, no engineer.', ''] as Emphasis,
    lead: 'Install the Shopify app, follow the three setup steps inside it, and Recete handles the rest. The in-app checklist shows what is left.',
    connect: {
      step: '01 · CONNECT',
      title: 'Install from the Shopify App Store',
      body: 'Approve the plan in Shopify, then link your WhatsApp number by scanning a QR code. Recete reads your catalog and new orders through the official Shopify API.',
      done: ['plan approved in Shopify', 'WhatsApp · your number linked', 'products · synced'],
    },
    teach: {
      step: '02 · TEACH',
      title: 'Teach it your products',
      body: 'Recete reads your product pages. Add usage instructions and return-prevention tips where it matters, then pick a bot name, tone and welcome message.',
      done: [
        ['product pages', 'read'],
        ['usage instructions', 'added'],
        ['return tips', 'added'],
        ['welcome message', 'ready'],
      ],
    },
    measure: {
      step: '03 · MEASURE',
      title: 'Go live and measure',
      body: 'Delivered orders start the conversation. Saved returns, reorders and customer sentiment show up in your dashboard. Cancel any time from Shopify.',
      example: 'example figures',
      figures: [
        ['saved returns', '12'],
        ['repeat purchases', '31'],
        ['resolved conversations', '148'],
      ],
      sentiment: ['average sentiment', 'positive'],
    },
  },
  features: {
    eyebrow: 'Features',
    title: [
      'Everything you need to turn one-time buyers into ',
      'repeat customers.',
      '',
    ] as Emphasis,
    lead: 'Six modules — one calm dashboard. Pick the workflows you need, leave the rest off. No feature creep, no agency required.',
    items: [
      {
        title: 'Post-purchase WhatsApp engagement',
        body: 'Personalized messages at the moments that matter — a usage guide on delivery, then check-ins on day 3 and day 14. Set up once, sent for every order.',
        tags: ['Delivery guide', 'Day 3 check-in', 'Day 14 follow-up'],
      },
      {
        title: 'AI conversations grounded in your product',
        body: 'Answers from your product pages and the usage instructions you add. Handles complaints, guides usage, and prevents returns — with a human handoff when it matters.',
        tags: ['RAG pipeline', 'Intent detection', 'Human handoff'],
      },
      {
        title: 'ROI dashboard, not vanity metrics',
        body: 'Saved returns, repeat purchases, sentiment, RFM cohorts. See what your post-purchase messaging is actually worth.',
        tags: ['ROI tracking', 'Sentiment', 'RFM cohorts'],
      },
      {
        title: 'Real-time order sync',
        body: 'Orders and fulfilments arrive from Shopify as they happen, so each message goes out at the right moment — no spreadsheets.',
        tags: ['Shopify webhooks', 'Delivery triggers', 'No manual export'],
      },
      {
        title: 'One-click install',
        body: 'Install from the Shopify App Store, approve a plan in Shopify, and link your store’s WhatsApp number by scanning a QR code — no API keys. Templates ready out of the box, zero coding required.',
        tags: ['App Store', 'QR link', 'Shopify billing'],
      },
      {
        title: 'Consent-first and GDPR-ready',
        body: 'Only customers who opted in are messaged, STOP works instantly, phone numbers are encrypted at rest, and every merchant gets our DPA. Customer data stays your data.',
        tags: ['GDPR', 'Encrypted at rest', 'DPA included'],
      },
    ],
  },
  demo: {
    eyebrow: 'Example conversations',
    title: ['Three conversations ', "your team doesn't have to have.", ''] as Emphasis,
    lead: 'Each one represents a real moment in the post-purchase journey — and a real margin point that Recete is protecting.',
    scenarios: [
      {
        id: 'return',
        title: 'Customer wants a return',
        desc: 'Stick-test on a ceramic pan. Recete diagnoses, sends the guide, prevents the refund.',
        script: [
          {
            side: 'in',
            text: 'Hi — the pan you sent is sticking already. Can I return it?',
            time: '10:42',
          },
          {
            side: 'out',
            text: 'Hey Lena, sorry to hear that. Ceramic just needs a different warm-up — can I send you the steps?',
            time: '10:42',
            tick: true,
          },
          { side: 'in', text: 'Sure', time: '10:43' },
          {
            side: 'out',
            text: "Heat on medium for 90s, swirl 1 tsp of oil, then cook. If it still sticks, tell me here and I'll get someone from the team.",
            time: '10:43',
            tick: true,
          },
          { side: 'in', text: 'Trying now 🙏', time: '10:43' },
        ] as ChatLine[],
      },
      {
        id: 'photo',
        title: 'Customer sends a photo',
        desc: 'On Growth and Pro, Recete looks at the photo and answers from your product guide.',
        script: [
          {
            side: 'in',
            img: 'photo · coffee grounds',
            text: 'Is this grind right for the filter?',
            time: '08:15',
          },
          {
            side: 'out',
            text: 'That looks a little fine for filter, Mark. The guide for this coffee suggests medium, about like sea salt.',
            time: '08:15',
            tick: true,
          },
          { side: 'in', text: 'Ah, that explains the bitter taste', time: '08:16' },
          {
            side: 'out',
            text: 'Exactly. Go two steps coarser and keep the brew around 3 minutes.',
            time: '08:16',
            tick: true,
          },
          { side: 'in', text: 'Brilliant, thanks.', time: '08:17' },
        ] as ChatLine[],
      },
      {
        id: 'checkin',
        title: 'Day-14 check-in',
        desc: 'Asks how it is going. A happy customer can get product suggestions; a problem goes to your team.',
        script: [
          {
            side: 'out',
            text: "Hi Selin — quick check-in. Two weeks in with the moisturiser, how's your skin feeling?",
            time: '19:04',
            tick: true,
          },
          { side: 'in', text: 'Genuinely good. Less dryness.', time: '19:11' },
          {
            side: 'out',
            text: 'Love that. Keep using it morning and evening on slightly damp skin.',
            time: '19:11',
            tick: true,
          },
          {
            side: 'out',
            text: '1. Gentle cleanser: shop.example/cleanser',
            time: '19:11',
            tick: true,
          },
          { side: 'in', text: 'Oh nice, will have a look', time: '19:13' },
        ] as ChatLine[],
      },
    ],
  },
  consent: {
    eyebrow: 'Consent & GDPR',
    title: ['Messages your customers ', 'actually want.', ''] as Emphasis,
    lead: 'Post-purchase messages only work when customers want them. Recete is built around consent, and gives you a checklist and a privacy-policy paragraph for your store.',
    points: [
      {
        title: 'Only customers who opted in',
        body: 'Recete messages customers who agreed to WhatsApp messages, for example with the opt-in on your Thank you page, and checks again right before every scheduled message.',
      },
      {
        title: 'STOP works instantly',
        body: 'A customer can reply STOP (or ask in their own words) and every message still scheduled for them is cancelled.',
      },
      {
        title: 'Your data, handled in the UK',
        body: 'Database and app run in London. Phone numbers are encrypted at rest, and every merchant gets our Data Processing Addendum.',
      },
    ],
    checklist: 'WhatsApp & GDPR checklist',
  },
  pricing: {
    eyebrow: 'Pricing',
    title: ['Simple, transparent pricing. ', 'No hidden fees.', ''] as Emphasis,
    monthly: 'Monthly',
    annual: 'Annual',
    annualSaving: 'save 2mo',
    recommended: 'Recommended',
    perMonth: 'month',
    perYear: 'year',
    talkToSales: 'Talk to sales',
    plans: [
      {
        desc: 'For lean teams validating post-purchase support and retention.',
        features: [
          '150 AI answers to customer questions / month',
          'Up to 20 products with usage guides',
          'Your own WhatsApp number',
          'Basic analytics',
        ],
      },
      {
        desc: 'For growing merchants with daily orders and customers who send photos.',
        features: [
          'Everything in Starter',
          '1,000 AI answers to customer questions / month',
          'Up to 500 products with usage guides',
          'Understands photos customers send',
          'Product link suggestions in conversations',
        ],
      },
      {
        desc: 'For high-volume brands that want room to grow and hands-on help.',
        features: [
          'Everything in Growth',
          '3,000 AI answers to customer questions / month',
          'Unlimited products with usage guides',
          'Customer reply rate in Analytics',
          'Priority setup and support',
        ],
      },
    ],
    breakEven: [
      'At a $40 average order, preventing ',
      'two returns',
      ' a month covers the Growth plan. Billed through your Shopify invoice. Every plan includes our DPA and email support.',
    ] as Emphasis,
    quota:
      "Messages after delivery don't count toward the monthly answers. When those are used up, new questions go to your team, with no extra charges.",
  },
  roi: {
    eyebrow: 'ROI calculator',
    title: ['Run your numbers. ', "It's not a leap of faith.", ''] as Emphasis,
    lead: 'An illustrative estimate, not a promise. Set the sliders to your store; the assumptions are listed underneath.',
    orders: 'Monthly orders',
    orderValue: 'Average order value',
    returnRate: 'Current return rate',
    percent: '{n}%',
    assumptions:
      'Assumptions (not measured results): 32% return reduction · 14% repeat lift on 35% margin · 65% of post-purchase tickets handled automatically at 7min each, $38/hour support cost.',
    resultLabel: 'Illustrative monthly recovery',
    result: [
      'That would be a ',
      '{n}× return',
      ' on the Growth plan at $69/mo, if these assumptions hold for your store.',
    ] as Emphasis,
    savedReturns: 'saved returns',
    repeatLift: 'repeat-purchase lift',
    supportSaved: 'support hours saved',
    total: 'monthly total',
  },
  faq: {
    eyebrow: 'FAQ',
    title: 'Common questions from merchants.',
    more: "Can't find what you're looking for?",
    items: [
      {
        q: 'How do I get started?',
        a: [
          'Install Recete from the Shopify App Store and approve a plan in Shopify. The app then walks you through the rest — product instructions, welcome message — with a checklist that shows what is left. Most merchants finish in about fifteen minutes.',
        ],
      },
      {
        q: 'Which customers will Recete message?',
        a: [
          'Only customers who agreed to WhatsApp messages. Email or SMS marketing consent does not count, so add the WhatsApp opt-in block to your Thank you page. Consent is checked again right before every scheduled message, and customers can reply STOP at any time. Our ',
          { text: 'WhatsApp & GDPR checklist', href: '/whatsapp-gdpr' },
          ' covers collecting consent and what to put in your privacy policy.',
        ],
      },
      {
        q: 'Do I need a support team to use Recete?',
        a: [
          'No. Recete is designed to reduce the manual support workload of a small team, not assume you have one. You can still enable human handoff for escalations or sensitive conversations.',
        ],
      },
      {
        q: 'How exactly does Recete reduce returns?',
        a: [
          "By sending proactive, timely WhatsApp messages with usage guidance and follow-ups that answer common questions before they become return requests. Many returns aren't about defective products — they're about confused customers.",
        ],
      },
      {
        q: 'Is customer data secure and GDPR-compliant?',
        a: [
          'Recete acts as your data processor under our ',
          { text: 'DPA', href: '/data-processing-addendum' },
          ". Data is encrypted in transit, phone numbers are encrypted at rest, and the database and app run in London. Shopify's customer data and deletion requests are handled automatically. The full list of providers is in our ",
          { text: 'Privacy Policy', href: '/privacy#sub-processors' },
          '.',
        ],
      },
      {
        q: 'Which languages does the AI support?',
        a: [
          "English, Turkish, German, Hungarian and Greek. You choose which ones your store replies in, and Recete answers in the customer's language when it is one of them.",
        ],
      },
    ] as Array<{ q: string; a: RichText }>,
  },
  cta: {
    eyebrow: 'Post-purchase AI · WhatsApp',
    title: ['Stop losing margin ', 'after checkout.', ''] as Emphasis,
    lead: "Install Recete in about fifteen minutes and start looking after every order you've worked so hard to win.",
    contact: 'Contact us',
    note: 'Billed through Shopify · cancel anytime',
  },
  footer: {
    about:
      'Post-purchase AI on WhatsApp. We help e-commerce merchants reduce returns, boost repeat purchases, and protect margin after checkout.',
    product: 'Product',
    productLinks: [
      { href: '#features', label: 'Features' },
      { href: '#how-it-works', label: 'How it works' },
      { href: '#pricing', label: 'Pricing' },
      { href: '#demo', label: 'Demo' },
      { href: '#roi', label: 'ROI calculator' },
    ],
    company: 'Company',
    companyLinks: [
      { href: '/about', label: 'About' },
      { href: '/help', label: 'Help' },
      { href: '/contact', label: 'Contact' },
    ],
    legal: 'Legal',
    legalLinks: [
      { href: '/privacy', label: 'Privacy' },
      { href: '/terms', label: 'Terms' },
      { href: '/cookie-policy', label: 'Cookies' },
      { href: '/data-processing-addendum', label: 'DPA' },
      { href: '/whatsapp-gdpr', label: 'WhatsApp & GDPR' },
      { href: '/security', label: 'Security' },
    ],
    copyright: '© 2026 Recete Ltd — built for e-commerce in London.',
  },
};

export type LandingCopy = typeof en;

const tr: LandingCopy = {
  numberLocale: 'tr-TR',
  money: '{n} $',
  nav: {
    tag: 'satış sonrası asistan',
    links: [
      { href: '#how-it-works', label: 'Nasıl çalışır' },
      { href: '#features', label: 'Özellikler' },
      { href: '#consent', label: 'İzin' },
      { href: '#pricing', label: 'Fiyatlar' },
      { href: '#faq', label: 'SSS' },
    ],
    toggleTheme: 'Temayı değiştir',
    light: 'Açık',
    dark: 'Koyu',
    login: 'Giriş yap',
    openMenu: 'Menüyü aç',
  },
  install: "Shopify'a yükle",
  hero: {
    eyebrow: 'WhatsApp · Satış sonrası yapay zekâ',
    title: ['İadeleri daha oluşmadan önleyerek ', 'masrafını çıkaran', ' satış sonrası asistan.'],
    body: 'Recete, WhatsApp üzerinden çalışan bir yapay zekâ asistanıdır. Ürün bilgilerinizi kullanarak soruları yanıtlar, kullanım rehberi gönderir ve sorunları destek talebine ya da iadeye dönüşmeden çözer.',
    howItWorks: 'Nasıl çalışır',
    note: 'Ödeme Shopify üzerinden · dilediğiniz an iptal · yaklaşık 15 dakikada kurulum',
    facts: [
      { k: '3', v: 'sipariş başına otomatik mesaj' },
      { k: '5', v: 'yanıt dili' },
      { k: '7/24', v: "WhatsApp'ta yanıt" },
    ],
    tags: ['sipariş #4821 · 2. gün', 'konu: kullanım sorusu', 'iade önlendi'],
    chat: [
      {
        side: 'in',
        text: 'Merhaba! Yeni seramik tavam yapışıyor, bir şeyi yanlış mı yapıyorum?',
        time: '10:42',
      },
      {
        side: 'out',
        text: 'Merhaba Elif 👋 Hemen bakalım: tavayı orta ateşte mi ısıtıyorsunuz, yüksek ateşte mi?',
        time: '10:42',
        tick: true,
      },
      { side: 'in', text: 'Genelde yüksek ateşte, eski tavamda öyle yapıyordum.', time: '10:43' },
      {
        side: 'out',
        img: 'ürün rehberi · ilk kullanım',
        text: 'Seramik yavaş ısınmayı sever: orta ateşte 90 saniye ısıtın, yağı sonra ekleyin. Kısa rehberi de bırakıyorum.',
        time: '10:43',
        tick: true,
      },
      { side: 'in', text: 'Aa, hemen deniyorum. Teşekkürler 🙏', time: '10:44' },
      {
        side: 'out',
        text: 'Yine yapışırsa buraya yazın, ekipten birine ileteyim.',
        time: '10:44',
        tick: true,
      },
    ],
  },
  phone: {
    status: 'çevrimiçi · genelde hemen yanıtlar',
    demoStatus: 'örnek',
    today: 'BUGÜN',
    message: 'Mesaj',
  },
  proof: {
    label: 'Shopify mağazaları için geliştirildi',
    facts: [
      'Shopify App Store uygulaması',
      'Kendi WhatsApp numaranız',
      'Her mesajdan önce izin kontrolü',
      "Birleşik Krallık şirketi · veriler Londra'da",
    ],
  },
  how: {
    eyebrow: 'Nasıl çalışır',
    title: ['On beş dakikada yayında. ', 'Ajans da yazılımcı da gerekmez.', ''],
    lead: 'Shopify uygulamasını yükleyin, içindeki üç kurulum adımını izleyin, gerisini Recete halletsin. Uygulamadaki liste kalan adımları gösterir.',
    connect: {
      step: '01 · BAĞLAYIN',
      title: "Shopify App Store'dan yükleyin",
      body: "Planı Shopify'da onaylayın, ardından QR kodunu okutarak WhatsApp numaranızı bağlayın. Recete, ürünlerinizi ve yeni siparişleri resmî Shopify API'si üzerinden okur.",
      done: ["plan Shopify'da onaylandı", 'WhatsApp · numaranız bağlandı', 'ürünler · aktarıldı'],
    },
    teach: {
      step: '02 · ÖĞRETİN',
      title: 'Ürünlerinizi öğretin',
      body: 'Recete ürün sayfalarınızı okur. Gereken yerlere kullanım bilgisi ve iadeyi önleyecek ipuçları ekleyin; asistanın adını, üslubunu ve karşılama mesajını seçin.',
      done: [
        ['ürün sayfaları', 'okundu'],
        ['kullanım bilgileri', 'eklendi'],
        ['iade ipuçları', 'eklendi'],
        ['karşılama mesajı', 'hazır'],
      ],
    },
    measure: {
      step: '03 · ÖLÇÜN',
      title: 'Yayına alın ve ölçün',
      body: "Teslim edilen her sipariş konuşmayı başlatır. Önlenen iadeleri, tekrar alışverişleri ve müşteri memnuniyetini panelinizde görürsünüz. Dilediğiniz an Shopify'dan iptal edebilirsiniz.",
      example: 'örnek rakamlar',
      figures: [
        ['önlenen iade', '12'],
        ['tekrar alışveriş', '31'],
        ['çözülen konuşma', '148'],
      ],
      sentiment: ['ortalama duygu', 'olumlu'],
    },
  },
  features: {
    eyebrow: 'Özellikler',
    title: ['Bir kez alışveriş yapanı ', 'sadık müşteriye', ' dönüştürmek için gereken her şey.'],
    lead: 'Altı bölüm, tek sade panel. İhtiyacınız olanı açın, gerisini kapalı bırakın.',
    items: [
      {
        title: 'Satış sonrası WhatsApp mesajları',
        body: 'Doğru anda kişiye özel mesaj: teslimatta kullanım rehberi, 3. ve 14. günde hal hatır mesajı. Bir kez kurarsınız, her sipariş için gönderilir.',
        tags: ['Teslimat rehberi', '3. gün mesajı', '14. gün takibi'],
      },
      {
        title: 'Ürününüzü bilen yapay zekâ',
        body: 'Yanıtlar ürün sayfalarınızdan ve eklediğiniz kullanım bilgilerinden gelir. Şikâyeti karşılar, kullanımı anlatır, iadeyi önler; gerektiğinde konuşmayı ekibinize devreder.',
        tags: ['Kendi bilgileriniz', 'Konu tespiti', 'Ekibe devir'],
      },
      {
        title: 'Gerçek etkiyi gösteren panel',
        body: 'Önlenen iadeler, tekrar alışverişler, müşteri duygusu ve müşteri grupları. Satış sonrası mesajlarınızın gerçekte ne kazandırdığını görün.',
        tags: ['Getiri takibi', 'Duygu analizi', 'Müşteri grupları'],
      },
      {
        title: 'Anlık sipariş aktarımı',
        body: "Siparişler ve teslimatlar Shopify'dan anında gelir, her mesaj doğru zamanda gider. Tabloyla uğraşmazsınız.",
        tags: ['Shopify bağlantısı', 'Teslimat takibi', 'Elle aktarım yok'],
      },
      {
        title: 'Tek tıkla kurulum',
        body: "Shopify App Store'dan yükleyin, planı Shopify'da onaylayın, mağazanızın WhatsApp numarasını QR koduyla bağlayın. API anahtarı ve kod gerekmez, şablonlar hazır gelir.",
        tags: ['App Store', 'QR ile bağlantı', 'Shopify faturası'],
      },
      {
        title: "Önce izin, GDPR'a hazır",
        body: 'Yalnızca izin veren müşterilere yazılır, STOP anında işler, telefon numaraları şifreli saklanır ve her mağazaya veri işleme sözleşmemiz (DPA) sunulur. Müşteri verisi sizindir.',
        tags: ['GDPR', 'Şifreli saklama', 'DPA dahil'],
      },
    ],
  },
  demo: {
    eyebrow: 'Örnek konuşmalar',
    title: ['Ekibinizin ', 'yapmak zorunda kalmayacağı', ' üç konuşma.'],
    lead: "Her biri satış sonrasında gerçekten yaşanan bir an ve Recete'nin koruduğu bir kâr kalemi.",
    scenarios: [
      {
        id: 'return',
        title: 'Müşteri iade istiyor',
        desc: 'Seramik tava yapışıyor. Recete nedenini bulur, rehberi gönderir, iadeyi önler.',
        script: [
          {
            side: 'in',
            text: 'Merhaba, gönderdiğiniz tava daha ilk günden yapışıyor. İade edebilir miyim?',
            time: '10:42',
          },
          {
            side: 'out',
            text: 'Merhaba Elif, bunu duyduğuma üzüldüm. Seramik biraz farklı ısıtılıyor; adımları göndereyim mi?',
            time: '10:42',
            tick: true,
          },
          { side: 'in', text: 'Olur', time: '10:43' },
          {
            side: 'out',
            text: 'Orta ateşte 90 saniye ısıtın, 1 tatlı kaşığı yağ gezdirin, sonra pişirin. Yine yapışırsa buraya yazın, ekipten birine ileteyim.',
            time: '10:43',
            tick: true,
          },
          { side: 'in', text: 'Hemen deniyorum 🙏', time: '10:43' },
        ],
      },
      {
        id: 'photo',
        title: 'Müşteri fotoğraf gönderiyor',
        desc: 'Growth ve Pro planlarında Recete fotoğrafa bakar ve ürün rehberinize göre yanıtlar.',
        script: [
          {
            side: 'in',
            img: 'fotoğraf · öğütülmüş kahve',
            text: 'Bu öğütüm filtre için uygun mu?',
            time: '08:15',
          },
          {
            side: 'out',
            text: 'Filtre için biraz ince görünüyor Mert. Bu kahvenin rehberi orta öğütüm öneriyor, deniz tuzu iriliğinde.',
            time: '08:15',
            tick: true,
          },
          { side: 'in', text: 'Demek acılık ondan', time: '08:16' },
          {
            side: 'out',
            text: 'Evet. İki kademe kalınlaştırın, demleme süresini de 3 dakika civarında tutun.',
            time: '08:16',
            tick: true,
          },
          { side: 'in', text: 'Harika, teşekkürler.', time: '08:17' },
        ],
      },
      {
        id: 'checkin',
        title: '14. gün mesajı',
        desc: 'Nasıl gittiğini sorar. Memnun müşteriye ürün önerebilir; sorun varsa ekibinize iletir.',
        script: [
          {
            side: 'out',
            text: 'Merhaba Selin, nemlendiriciyi iki haftadır kullanıyorsunuz. Cildiniz nasıl?',
            time: '19:04',
            tick: true,
          },
          { side: 'in', text: 'Gerçekten iyi, kuruluk azaldı.', time: '19:11' },
          {
            side: 'out',
            text: 'Çok sevindim. Sabah ve akşam, cildiniz hafif nemliyken kullanmaya devam edin.',
            time: '19:11',
            tick: true,
          },
          {
            side: 'out',
            text: '1. Nazik temizleyici: shop.example/temizleyici',
            time: '19:11',
            tick: true,
          },
          { side: 'in', text: 'Güzelmiş, bakacağım', time: '19:13' },
        ],
      },
    ],
  },
  consent: {
    eyebrow: 'İzin ve GDPR',
    title: ['Müşterilerinizin ', 'gerçekten istediği', ' mesajlar.'],
    lead: 'Satış sonrası mesajlar ancak müşteri isterse işe yarar. Recete izin üzerine kuruludur; size bir kontrol listesi ve gizlilik politikanıza ekleyebileceğiniz hazır bir paragraf verir.',
    points: [
      {
        title: 'Yalnızca izin veren müşteriler',
        body: 'Recete, örneğin teşekkür sayfanızdaki izin bloğuyla WhatsApp mesajlarına onay veren müşterilere yazar ve planlanan her mesajdan hemen önce izni yeniden kontrol eder.',
      },
      {
        title: 'STOP anında işler',
        body: 'Müşteri STOP veya DUR yazınca ya da bunu kendi sözleriyle isteyince, bekleyen bütün mesajları iptal edilir.',
      },
      {
        title: "Verileriniz Birleşik Krallık'ta",
        body: "Veritabanı ve uygulama Londra'da çalışır. Telefon numaraları şifreli saklanır, her mağazaya veri işleme sözleşmemiz (DPA) sunulur.",
      },
    ],
    checklist: 'WhatsApp ve GDPR kontrol listesi',
  },
  pricing: {
    eyebrow: 'Fiyatlar',
    title: ['Sade ve açık fiyatlar. ', 'Gizli ücret yok.', ''],
    monthly: 'Aylık',
    annual: 'Yıllık',
    annualSaving: '2 ay bedava',
    recommended: 'Önerilen',
    perMonth: 'ay',
    perYear: 'yıl',
    talkToSales: 'Bize yazın',
    plans: [
      {
        desc: 'Satış sonrası desteği denemek isteyen küçük ekipler için.',
        features: [
          'Müşteri sorularına ayda 150 yapay zekâ yanıtı',
          'En fazla 20 ürün için kullanım rehberi',
          'Kendi WhatsApp numaranız',
          'Temel analizler',
        ],
      },
      {
        desc: 'Her gün sipariş alan, müşterileri fotoğraf gönderen büyüyen mağazalar için.',
        features: [
          "Starter'daki her şey",
          'Müşteri sorularına ayda 1.000 yapay zekâ yanıtı',
          'En fazla 500 ürün için kullanım rehberi',
          'Müşterinin gönderdiği fotoğrafı anlar',
          'Konuşmada ürün bağlantısı önerir',
        ],
      },
      {
        desc: 'Büyümeye yer ve yakın destek isteyen, sipariş hacmi yüksek markalar için.',
        features: [
          "Growth'taki her şey",
          'Müşteri sorularına ayda 3.000 yapay zekâ yanıtı',
          'Sınırsız ürün için kullanım rehberi',
          'Analizlerde müşteri yanıt oranı',
          'Öncelikli kurulum ve destek',
        ],
      },
    ],
    breakEven: [
      'Ortalama 40 $ sepette ayda ',
      'iki iadeyi',
      ' önlemek Growth planını karşılar. Ödeme Shopify faturanızdan alınır. Her planda DPA ve e-posta desteği vardır.',
    ],
    quota:
      'Teslimat sonrası mesajlar aylık yanıt kotasından düşmez. Kota dolunca yeni sorular ekibinize yönlendirilir, ek ücret alınmaz.',
  },
  roi: {
    eyebrow: 'Getiri hesaplayıcı',
    title: ['Kendi rakamlarınızla ', 'hesaplayın.', ''],
    lead: 'Bu bir örnek hesaptır, vaat değildir. Kaydırıcıları mağazanıza göre ayarlayın; varsayımlar altta yazıyor.',
    orders: 'Aylık sipariş',
    orderValue: 'Ortalama sepet tutarı',
    returnRate: 'Şu anki iade oranı',
    percent: '%{n}',
    assumptions:
      "Varsayımlar (ölçülmüş sonuç değildir): iadelerde %32 azalma · %35 kâr marjıyla tekrar alışverişte %14 artış · satış sonrası taleplerin %65'i otomatik yanıtlanır, talep başına 7 dakika, saatlik destek maliyeti 38 $.",
    resultLabel: 'Örnek aylık kazanç',
    result: [
      'Bu varsayımlar mağazanız için geçerliyse, aylık 69 $ olan Growth planının ',
      '{n} katı',
      ' geri döner.',
    ],
    savedReturns: 'önlenen iadeler',
    repeatLift: 'tekrar alışveriş artışı',
    supportSaved: 'destek süresinden kazanç',
    total: 'aylık toplam',
  },
  faq: {
    eyebrow: 'SSS',
    title: 'Mağazaların sık sorduğu sorular.',
    more: 'Aradığınızı bulamadınız mı?',
    items: [
      {
        q: 'Nasıl başlarım?',
        a: [
          "Recete'yi Shopify App Store'dan yükleyip planı Shopify'da onaylayın. Uygulama ürün bilgileri ve karşılama mesajı gibi kalan adımlarda size yol gösterir, listede neyin kaldığını görürsünüz. Kurulum çoğu mağazada yaklaşık on beş dakika sürer.",
        ],
      },
      {
        q: 'Recete hangi müşterilere yazar?',
        a: [
          'Yalnızca WhatsApp mesajlarına izin verenlere. E-posta veya SMS pazarlama izni yeterli değildir; bu yüzden teşekkür sayfanıza WhatsApp izin bloğunu ekleyin. İzin, planlanan her mesajdan hemen önce yeniden kontrol edilir ve müşteri dilediği an STOP veya DUR yazabilir. İzin toplamayı ve gizlilik politikanıza ne yazacağınızı ',
          { text: 'WhatsApp ve GDPR kontrol listemizde', href: '/whatsapp-gdpr' },
          ' bulabilirsiniz (İngilizce).',
        ],
      },
      {
        q: 'Recete için bir destek ekibim olması gerekir mi?',
        a: [
          'Hayır. Recete, küçük bir ekibin elle yaptığı destek işini azaltmak için tasarlandı. Hassas konuşmaları yine de siz devralabilirsiniz.',
        ],
      },
      {
        q: 'Recete iadeleri nasıl azaltır?',
        a: [
          'Müşteri sormadan, doğru zamanda kullanım bilgisi ve takip mesajı göndererek; sık sorulan sorular böylece iade talebine dönüşmeden yanıtlanır. Birçok iadenin nedeni bozuk ürün değil, ürünü nasıl kullanacağını bilemeyen müşteridir.',
        ],
      },
      {
        q: "Müşteri verileri güvende mi, GDPR'a uygun mu?",
        a: [
          'Recete, ',
          { text: 'veri işleme sözleşmemiz (DPA)', href: '/data-processing-addendum' },
          " kapsamında verileri sizin adınıza işler. Veriler aktarım sırasında, telefon numaraları saklanırken de şifrelenir; veritabanı ve uygulama Londra'da çalışır. Shopify'dan gelen müşteri verisi ve silme talepleri otomatik karşılanır. Sağlayıcıların tam listesi ",
          { text: 'Gizlilik Politikamızda', href: '/privacy#sub-processors' },
          ' yer alır (İngilizce).',
        ],
      },
      {
        q: 'Yapay zekâ hangi dilleri destekliyor?',
        a: [
          'İngilizce, Türkçe, Almanca, Macarca ve Yunanca. Mağazanızın hangi dillerde yanıt vereceğini siz seçersiniz; müşterinin dili bunlardan biriyse Recete o dilde yanıtlar.',
        ],
      },
    ],
  },
  cta: {
    eyebrow: 'Satış sonrası yapay zekâ · WhatsApp',
    title: ['Kârınızı ', 'satıştan sonra', ' kaybetmeyin.'],
    lead: "Recete'yi yaklaşık on beş dakikada kurun, emek vererek kazandığınız her siparişle ilgilenmeye başlayın.",
    contact: 'Bize ulaşın',
    note: 'Ödeme Shopify üzerinden · dilediğiniz an iptal',
  },
  footer: {
    about:
      "WhatsApp'ta satış sonrası yapay zekâ. E-ticaret mağazalarının iadeleri azaltmasına, tekrar alışverişi artırmasına ve kârını korumasına yardımcı oluyoruz.",
    product: 'Ürün',
    productLinks: [
      { href: '#features', label: 'Özellikler' },
      { href: '#how-it-works', label: 'Nasıl çalışır' },
      { href: '#pricing', label: 'Fiyatlar' },
      { href: '#demo', label: 'Örnek konuşmalar' },
      { href: '#roi', label: 'Getiri hesaplayıcı' },
    ],
    company: 'Şirket',
    companyLinks: [
      { href: '/about', label: 'Hakkımızda' },
      { href: '/help', label: 'Yardım' },
      { href: '/contact', label: 'İletişim' },
    ],
    legal: 'Yasal (İngilizce)',
    legalLinks: [
      { href: '/privacy', label: 'Gizlilik' },
      { href: '/terms', label: 'Kullanım koşulları' },
      { href: '/cookie-policy', label: 'Çerezler' },
      { href: '/data-processing-addendum', label: 'Veri işleme (DPA)' },
      { href: '/whatsapp-gdpr', label: 'WhatsApp ve GDPR' },
      { href: '/security', label: 'Güvenlik' },
    ],
    copyright: "© 2026 Recete Ltd — Londra'da e-ticaret için geliştirildi.",
  },
};

export const LANDING_COPY: Record<string, LandingCopy> = { en, tr };
