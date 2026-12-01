/*
  Warnings:

  - A unique constraint covering the columns `[token_verificacion_perfil]` on the table `users` will be added. If there are existing duplicate values, this will fail.

*/
-- AlterTable
ALTER TABLE "users" ADD COLUMN     "datos_perfil_pendientes" JSONB,
ADD COLUMN     "expira_verificacion_perfil" TIMESTAMP(3),
ADD COLUMN     "token_verificacion_perfil" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "users_token_verificacion_perfil_key" ON "users"("token_verificacion_perfil");
