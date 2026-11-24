-- CreateTable
CREATE TABLE "MiniAppUser" (
    "id" TEXT NOT NULL,
    "openid" TEXT NOT NULL,
    "unionid" TEXT,
    "nickname" TEXT,
    "avatarUrl" TEXT,
    "phone" TEXT,
    "lastLoginAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MiniAppUser_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MiniConfig" (
    "key" TEXT NOT NULL,
    "value" JSONB NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MiniConfig_pkey" PRIMARY KEY ("key")
);

-- CreateTable
CREATE TABLE "MiniProduct" (
    "id" SERIAL NOT NULL,
    "gameKey" TEXT NOT NULL,
    "gameTitle" TEXT NOT NULL,
    "categoryKey" TEXT NOT NULL,
    "categoryTitle" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "describe" TEXT NOT NULL DEFAULT '',
    "priceCents" INTEGER NOT NULL,
    "originalPriceCents" INTEGER NOT NULL DEFAULT 0,
    "tag" TEXT,
    "coverColor" INTEGER NOT NULL DEFAULT 1,
    "contents" TEXT,
    "saleCount" INTEGER NOT NULL DEFAULT 0,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MiniProduct_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MiniProductSku" (
    "id" SERIAL NOT NULL,
    "productId" INTEGER NOT NULL,
    "name" TEXT NOT NULL,
    "durationMin" INTEGER NOT NULL DEFAULT 60,
    "priceCents" INTEGER NOT NULL,
    "originalPriceCents" INTEGER NOT NULL DEFAULT 0,
    "desc" TEXT,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MiniProductSku_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MiniFavorite" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "productId" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MiniFavorite_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MiniOrder" (
    "id" SERIAL NOT NULL,
    "no" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "productId" INTEGER NOT NULL,
    "skuId" INTEGER NOT NULL,
    "productTitle" TEXT NOT NULL,
    "skuName" TEXT NOT NULL,
    "count" INTEGER NOT NULL DEFAULT 1,
    "unitPriceCents" INTEGER NOT NULL,
    "totalCents" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING_PAY',
    "payExpireAt" TIMESTAMP(3),
    "paidAt" TIMESTAMP(3),
    "wxTransactionId" TEXT,
    "remark" TEXT,
    "internalOrderId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MiniOrder_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "MiniAppUser_openid_key" ON "MiniAppUser"("openid");

-- CreateIndex
CREATE INDEX "MiniAppUser_lastLoginAt_idx" ON "MiniAppUser"("lastLoginAt");

-- CreateIndex
CREATE INDEX "MiniProduct_gameKey_categoryKey_enabled_idx" ON "MiniProduct"("gameKey", "categoryKey", "enabled");

-- CreateIndex
CREATE INDEX "MiniProduct_sortOrder_idx" ON "MiniProduct"("sortOrder");

-- CreateIndex
CREATE INDEX "MiniProductSku_productId_sortOrder_idx" ON "MiniProductSku"("productId", "sortOrder");

-- CreateIndex
CREATE INDEX "MiniFavorite_userId_idx" ON "MiniFavorite"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "MiniFavorite_userId_productId_key" ON "MiniFavorite"("userId", "productId");

-- CreateIndex
CREATE UNIQUE INDEX "MiniOrder_no_key" ON "MiniOrder"("no");

-- CreateIndex
CREATE INDEX "MiniOrder_userId_createdAt_idx" ON "MiniOrder"("userId", "createdAt");

-- CreateIndex
CREATE INDEX "MiniOrder_userId_status_idx" ON "MiniOrder"("userId", "status");

-- CreateIndex
CREATE INDEX "MiniOrder_status_payExpireAt_idx" ON "MiniOrder"("status", "payExpireAt");

-- AddForeignKey
ALTER TABLE "MiniProductSku" ADD CONSTRAINT "MiniProductSku_productId_fkey" FOREIGN KEY ("productId") REFERENCES "MiniProduct"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MiniFavorite" ADD CONSTRAINT "MiniFavorite_userId_fkey" FOREIGN KEY ("userId") REFERENCES "MiniAppUser"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MiniFavorite" ADD CONSTRAINT "MiniFavorite_productId_fkey" FOREIGN KEY ("productId") REFERENCES "MiniProduct"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MiniOrder" ADD CONSTRAINT "MiniOrder_userId_fkey" FOREIGN KEY ("userId") REFERENCES "MiniAppUser"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MiniOrder" ADD CONSTRAINT "MiniOrder_productId_fkey" FOREIGN KEY ("productId") REFERENCES "MiniProduct"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MiniOrder" ADD CONSTRAINT "MiniOrder_skuId_fkey" FOREIGN KEY ("skuId") REFERENCES "MiniProductSku"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

