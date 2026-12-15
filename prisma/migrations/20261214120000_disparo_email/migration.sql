-- Área E-mail: marca a campanha criada como disparo de e-mail. Só acrescenta uma coluna com valor padrão (não mexe em dados).
ALTER TABLE "Campaign" ADD COLUMN "emailOnly" BOOLEAN NOT NULL DEFAULT false;

-- DESFAZER: ALTER TABLE "Campaign" DROP COLUMN "emailOnly";
