-- AlterTable
ALTER TABLE "MiniOrder" ADD COLUMN     "discountCents" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "userCouponId" INTEGER;

-- CreateTable
CREATE TABLE "MiniCoupon" (
    "id" SERIAL NOT NULL,
    "title" TEXT NOT NULL,
    "type" TEXT NOT NULL DEFAULT 'AMOUNT',
    "amountCents" INTEGER NOT NULL DEFAULT 0,
    "percentOff" INTEGER NOT NULL DEFAULT 0,
    "minAmountCents" INTEGER NOT NULL DEFAULT 0,
    "totalQty" INTEGER NOT NULL DEFAULT 0,
    "claimedQty" INTEGER NOT NULL DEFAULT 0,
    "perUserLimit" INTEGER NOT NULL DEFAULT 1,
    "validFrom" TIMESTAMP(3),
    "validTo" TIMESTAMP(3),
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MiniCoupon_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MiniUserCoupon" (
    "id" SERIAL NOT NULL,
    "couponId" INTEGER NOT NULL,
    "userId" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'UNUSED',
    "orderId" INTEGER,
    "claimedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "usedAt" TIMESTAMP(3),
    "expireAt" TIMESTAMP(3),

    CONSTRAINT "MiniUserCoupon_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "MiniCoupon_enabled_sortOrder_idx" ON "MiniCoupon"("enabled", "sortOrder");

-- CreateIndex
CREATE INDEX "MiniUserCoupon_userId_status_idx" ON "MiniUserCoupon"("userId", "status");

-- CreateIndex
CREATE INDEX "MiniUserCoupon_couponId_status_idx" ON "MiniUserCoupon"("couponId", "status");

-- AddForeignKey
ALTER TABLE "MiniUserCoupon" ADD CONSTRAINT "MiniUserCoupon_couponId_fkey" FOREIGN KEY ("couponId") REFERENCES "MiniCoupon"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MiniUserCoupon" ADD CONSTRAINT "MiniUserCoupon_userId_fkey" FOREIGN KEY ("userId") REFERENCES "MiniAppUser"("id") ON DELETE CASCADE ON UPDATE CASCADE;

