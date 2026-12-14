-- Aquecimento feito pelo sistema: contas parceiras e e-mails de aquecimento. Só cria tabelas novas (não mexe nas existentes).

-- CreateTable
CREATE TABLE "WarmupPartner" (
    "id" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "address" TEXT NOT NULL,
    "smtpHost" TEXT NOT NULL,
    "smtpPort" INTEGER NOT NULL,
    "smtpSecure" BOOLEAN NOT NULL,
    "imapHost" TEXT NOT NULL,
    "imapPort" INTEGER NOT NULL,
    "imapSecure" BOOLEAN NOT NULL,
    "passwordEnc" TEXT NOT NULL,
    "lastCheckedAt" TIMESTAMP(3),
    "lastError" TEXT,
    "lastErrorAt" TIMESTAMP(3),
    "clientId" TEXT NOT NULL DEFAULT '',

    CONSTRAINT "WarmupPartner_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WarmupMessage" (
    "id" TEXT NOT NULL,
    "sentAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "mailboxId" TEXT NOT NULL,
    "partnerId" TEXT,
    "subject" TEXT NOT NULL,
    "emailMessageId" TEXT NOT NULL,
    "foundAt" TIMESTAMP(3),
    "inSpam" BOOLEAN,
    "repliedAt" TIMESTAMP(3),
    "clientId" TEXT NOT NULL DEFAULT '',

    CONSTRAINT "WarmupMessage_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "WarmupPartner_clientId_idx" ON "WarmupPartner"("clientId");

-- CreateIndex
CREATE UNIQUE INDEX "WarmupPartner_clientId_address_key" ON "WarmupPartner"("clientId", "address");

-- CreateIndex
CREATE INDEX "WarmupMessage_clientId_idx" ON "WarmupMessage"("clientId");

-- CreateIndex
CREATE INDEX "WarmupMessage_mailboxId_sentAt_idx" ON "WarmupMessage"("mailboxId", "sentAt");

-- CreateIndex
CREATE INDEX "WarmupMessage_partnerId_foundAt_idx" ON "WarmupMessage"("partnerId", "foundAt");

-- AddForeignKey
ALTER TABLE "WarmupPartner" ADD CONSTRAINT "WarmupPartner_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "Client"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WarmupMessage" ADD CONSTRAINT "WarmupMessage_mailboxId_fkey" FOREIGN KEY ("mailboxId") REFERENCES "Mailbox"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WarmupMessage" ADD CONSTRAINT "WarmupMessage_partnerId_fkey" FOREIGN KEY ("partnerId") REFERENCES "WarmupPartner"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WarmupMessage" ADD CONSTRAINT "WarmupMessage_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "Client"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Defesa em profundidade no Supabase (igual à migração de segurança): RLS ligado nas tabelas novas.
ALTER TABLE "WarmupPartner" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "WarmupMessage" ENABLE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    EXECUTE format('REVOKE ALL ON ALL TABLES IN SCHEMA %I FROM anon', current_schema());
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    EXECUTE format('REVOKE ALL ON ALL TABLES IN SCHEMA %I FROM authenticated', current_schema());
  END IF;
END $$;

-- DESFAZER: DROP TABLE "WarmupMessage"; DROP TABLE "WarmupPartner";
