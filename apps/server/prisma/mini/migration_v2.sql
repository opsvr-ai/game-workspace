-- CreateTable
CREATE TABLE "MiniReview" (
    "id" SERIAL NOT NULL,
    "orderId" INTEGER NOT NULL,
    "userId" TEXT NOT NULL,
    "productId" INTEGER NOT NULL,
    "rating" INTEGER NOT NULL,
    "content" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MiniReview_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MiniRefund" (
    "id" SERIAL NOT NULL,
    "orderId" INTEGER NOT NULL,
    "userId" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "description" TEXT,
    "amountCents" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "reply" TEXT,
    "handledAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MiniRefund_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MiniComplaint" (
    "id" SERIAL NOT NULL,
    "orderId" INTEGER,
    "userId" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "content" TEXT NOT NULL,
    "contact" TEXT,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "reply" TEXT,
    "handledAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MiniComplaint_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "MiniReview_orderId_key" ON "MiniReview"("orderId");

-- CreateIndex
CREATE INDEX "MiniReview_productId_createdAt_idx" ON "MiniReview"("productId", "createdAt");

-- CreateIndex
CREATE INDEX "MiniReview_userId_createdAt_idx" ON "MiniReview"("userId", "createdAt");

-- CreateIndex
CREATE INDEX "MiniRefund_status_createdAt_idx" ON "MiniRefund"("status", "createdAt");

-- CreateIndex
CREATE INDEX "MiniRefund_orderId_idx" ON "MiniRefund"("orderId");

-- CreateIndex
CREATE INDEX "MiniComplaint_status_createdAt_idx" ON "MiniComplaint"("status", "createdAt");

-- CreateIndex
CREATE INDEX "MiniComplaint_userId_createdAt_idx" ON "MiniComplaint"("userId", "createdAt");

-- AddForeignKey
ALTER TABLE "MiniReview" ADD CONSTRAINT "MiniReview_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "MiniOrder"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MiniReview" ADD CONSTRAINT "MiniReview_userId_fkey" FOREIGN KEY ("userId") REFERENCES "MiniAppUser"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MiniReview" ADD CONSTRAINT "MiniReview_productId_fkey" FOREIGN KEY ("productId") REFERENCES "MiniProduct"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MiniRefund" ADD CONSTRAINT "MiniRefund_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "MiniOrder"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MiniRefund" ADD CONSTRAINT "MiniRefund_userId_fkey" FOREIGN KEY ("userId") REFERENCES "MiniAppUser"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MiniComplaint" ADD CONSTRAINT "MiniComplaint_userId_fkey" FOREIGN KEY ("userId") REFERENCES "MiniAppUser"("id") ON DELETE CASCADE ON UPDATE CASCADE;

