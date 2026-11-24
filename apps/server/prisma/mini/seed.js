"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
/**
 * 小程序 P1 种子数据：商品 / 规格 / 首页配置
 *
 * 跑法（在 apps/server 下）：
 *   pnpm db:seed:mini
 *
 * 幂等：按商品 title 判重，已存在就跳过；配置项用 upsert。
 */
const client_1 = require("../../generated/mini-client");
const prisma = new client_1.PrismaClient();
const PRODUCTS = [
    {
        gameKey: 'delta_mobile',
        gameTitle: '三角洲手游',
        categoryKey: 'huhang',
        categoryTitle: '护航',
        title: '烽火地带 · 护航一小时',
        describe: '白金以上陪练 1v1 护航，物资全归你',
        priceCents: 5800,
        originalPriceCents: 8800,
        tag: '热销',
        coverColor: 1,
        saleCount: 326,
        sortOrder: 10,
        skus: [
            { name: '一小时', durationMin: 60, priceCents: 5800, originalPriceCents: 8800, desc: '1 小时连护航' },
            { name: '两小时', durationMin: 120, priceCents: 10800, originalPriceCents: 17600, desc: '省 8 元' },
            { name: '包夜 6 小时', durationMin: 360, priceCents: 28800, originalPriceCents: 52800, desc: '最划算' },
        ],
    },
    {
        gameKey: 'delta_mobile',
        gameTitle: '三角洲手游',
        categoryKey: 'huhang',
        categoryTitle: '护航',
        title: '烽火地带 · 护航三小时',
        describe: '连打三局，稳定出金，全程录屏',
        priceCents: 16800,
        originalPriceCents: 24000,
        tag: '包段',
        coverColor: 2,
        saleCount: 158,
        sortOrder: 20,
        skus: [
            { name: '三小时', durationMin: 180, priceCents: 16800, originalPriceCents: 24000, desc: '连打三局' },
            { name: '五小时', durationMin: 300, priceCents: 26800, originalPriceCents: 40000, desc: '送一次复盘' },
        ],
    },
    {
        gameKey: 'delta_mobile',
        gameTitle: '三角洲手游',
        categoryKey: 'peilian',
        categoryTitle: '陪练',
        title: '全面战场 · 陪练单局',
        describe: '枪法教学 + 点位讲解，新人友好',
        priceCents: 3900,
        originalPriceCents: 5900,
        coverColor: 3,
        saleCount: 512,
        sortOrder: 30,
        skus: [
            { name: '单局', durationMin: 45, priceCents: 3900, originalPriceCents: 5900, desc: '一局一结算' },
            { name: '三局', durationMin: 135, priceCents: 10800, originalPriceCents: 17700, desc: '更划算' },
        ],
    },
    {
        gameKey: 'delta_mobile',
        gameTitle: '三角洲手游',
        categoryKey: 'peilian',
        categoryTitle: '陪练',
        title: '全面战场 · 陪练包夜',
        describe: '24:00-06:00 常驻，随叫随到',
        priceCents: 28800,
        originalPriceCents: 38000,
        tag: '夜场',
        coverColor: 4,
        saleCount: 87,
        sortOrder: 40,
        skus: [
            { name: '包夜 6 小时', durationMin: 360, priceCents: 28800, originalPriceCents: 38000, desc: '0 点至 6 点' },
            { name: '包夜 8 小时', durationMin: 480, priceCents: 35800, originalPriceCents: 48000, desc: '0 点至 8 点' },
        ],
    },
    {
        gameKey: 'delta_mobile',
        gameTitle: '三角洲手游',
        categoryKey: 'daixin',
        categoryTitle: '带新',
        title: '萌新带练 · 新手 10 局',
        describe: '从零开始，教到能自己打',
        priceCents: 12800,
        originalPriceCents: 18000,
        coverColor: 5,
        saleCount: 204,
        sortOrder: 50,
        skus: [
            { name: '10 局', durationMin: 450, priceCents: 12800, originalPriceCents: 18000, desc: '含基础教学' },
            { name: '20 局', durationMin: 900, priceCents: 23800, originalPriceCents: 33600, desc: '含进阶复盘' },
        ],
    },
    {
        gameKey: 'delta_pc',
        gameTitle: '三角洲端游',
        categoryKey: 'zudui',
        categoryTitle: '组队',
        title: '端游 · 组队开黑三局',
        describe: '固定车队，沟通顺畅不压力',
        priceCents: 9800,
        originalPriceCents: 13800,
        tag: '热门',
        coverColor: 6,
        saleCount: 143,
        sortOrder: 60,
        skus: [
            { name: '三局', durationMin: 180, priceCents: 9800, originalPriceCents: 13800, desc: '固定车队' },
            { name: '五局', durationMin: 300, priceCents: 14800, originalPriceCents: 21000, desc: '送战术复盘' },
        ],
    },
    {
        gameKey: 'delta_pc',
        gameTitle: '三角洲端游',
        categoryKey: 'jiaoxue',
        categoryTitle: '教学',
        title: '端游 · 一对一教学',
        describe: '按键设置、压枪、身法，定制教学',
        priceCents: 15800,
        originalPriceCents: 22000,
        coverColor: 1,
        saleCount: 66,
        sortOrder: 70,
        skus: [
            { name: '一小时', durationMin: 60, priceCents: 15800, originalPriceCents: 22000, desc: '一对一' },
            { name: '两小时', durationMin: 120, priceCents: 28800, originalPriceCents: 40000, desc: '含作业批改' },
        ],
    },
    {
        gameKey: 'delta_pc',
        gameTitle: '三角洲端游',
        categoryKey: 'zudui',
        categoryTitle: '组队',
        title: '端游 · 包周车队',
        describe: '一周内随时约，车队固定不换人',
        priceCents: 46800,
        originalPriceCents: 62000,
        tag: '包周',
        coverColor: 2,
        saleCount: 31,
        sortOrder: 80,
        skus: [
            { name: '包周', durationMin: 2100, priceCents: 46800, originalPriceCents: 62000, desc: '7 天内不限次' },
        ],
    },
];
const CONFIGS = [
    {
        key: 'notice',
        value: '全部陪练已完成实名与录屏考核，服务不满意可申请全额退款',
    },
    {
        key: 'kefu_wechat',
        value: 'chunlv_kefu',
    },
    {
        key: 'search_hot',
        value: ['护航', '陪练', '包夜', '带新', '改枪', '特勤处'],
    },
    {
        key: 'banners',
        value: [
            { id: 1, title: '新客首单立减 10 元', sub: '护航/陪练通用', color: 1 },
            { id: 2, title: '包夜场 24:00-06:00', sub: '常驻陪练在线', color: 2 },
            { id: 3, title: '不爽就免单', sub: '全程录屏保障', color: 3 },
        ],
    },
];
async function main() {
    for (const p of PRODUCTS) {
        const exist = await prisma.miniProduct.findFirst({ where: { title: p.title } });
        if (exist) {
            console.log(`跳过（已存在）: ${p.title}`);
            continue;
        }
        const { skus, ...product } = p;
        await prisma.miniProduct.create({
            data: {
                ...product,
                contents: `<p>${p.describe}</p><p>服务保障：全程录屏 · 不爽免单 · 不满意可退款</p>`,
                skus: {
                    create: skus.map((s, i) => ({ ...s, sortOrder: (i + 1) * 10 })),
                },
            },
        });
        console.log(`已创建: ${p.title}（${skus.length} 个规格）`);
    }
    for (const c of CONFIGS) {
        await prisma.miniConfig.upsert({
            where: { key: c.key },
            create: { key: c.key, value: c.value },
            update: { value: c.value },
        });
        console.log(`配置已写入: ${c.key}`);
    }
}
main()
    .then(async () => {
    await prisma.$disconnect();
    console.log('小程序种子数据完成');
})
    .catch(async (e) => {
    console.error('种子数据失败:', e);
    await prisma.$disconnect();
    process.exit(1);
});
