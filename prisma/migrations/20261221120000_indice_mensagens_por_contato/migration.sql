-- Acha as mensagens de um contato sem ler a tabela inteira. Só acrescenta um índice (não mexe em dados).
CREATE INDEX IF NOT EXISTS "Message_leadId_deliveredAt_idx" ON "Message"("leadId", "deliveredAt");

-- DESFAZER: DROP INDEX "Message_leadId_deliveredAt_idx";
