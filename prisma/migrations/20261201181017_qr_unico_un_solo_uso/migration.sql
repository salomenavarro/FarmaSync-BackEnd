/*
  Warnings:

  - A unique constraint covering the columns `[codigo_qr]` on the table `reservas` will be added. If there are existing duplicate values, this will fail.

*/
-- AlterTable
ALTER TABLE "reservas" ADD COLUMN     "qr_usado_en" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "sedes" ALTER COLUMN "horaCierre" SET DEFAULT '16:30';

-- CreateIndex
CREATE UNIQUE INDEX "reservas_codigo_qr_key" ON "reservas"("codigo_qr");
