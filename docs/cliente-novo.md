# Cliente novo: passo a passo

Escrito depois do ensaio de 2026-12-24, na ordem em que cada tela libera a próxima. Vale para todo cliente que usa WhatsApp.
Chaves e senhas: só no gerenciador de senhas da DOR$ e nos campos indicados; nunca em chat, e-mail ou commit.

## 1. Painel: criar o cliente
1. `painel.…` › **Novo cliente**: nome, primeira pessoa, plano e orçamento de IA.
2. Mande o link para a pessoa escolher a senha (vale 7 dias, uma vez só). Se perder, gere outro em "Pessoas com acesso".
3. Anote o **id do cliente**: é o fim do endereço da página dele, `/clientes/<id>`. Ele entra no passo 4.

O cliente nasce com o assistente pausado e com aprovação obrigatória.

## 2. CRM: criar a organização
1. `crm.…/admin/tenants` › **Novo tenant**. Com o e-mail de quem já está logado como administrador, nenhum convite é gerado.
2. No seletor do topo, troque para a organização nova. **Confira o nome no topo antes de cada passo daqui em diante.**
3. Na primeira entrada o CRM abre a configuração inicial, e nada mais abre antes dela: preencha "Seu negócio", aceite os Termos (quem aceita é a pessoa responsável) e use **Pular** nos outros cinco passos.
   Não treine o agente de IA do CRM: quem responde é o nosso sistema, e os dois ligados responderiam em dobro.

## 3. Chave de acesso
1. CRM › Configurações › API Tokens › **Criar token**, com `mcp:read`, `mcp:write` e `role:manager`. A chave aparece uma vez só. Se ela tiver validade, anote a data: vencida, o WhatsApp do cliente para.
2. Painel › cliente › WhatsApp › cole e clique em **Guardar a chave**. O painel testa antes de guardar.

## 4. Aviso na hora (uma regra por cliente)
CRM › Webhooks › Automações › **Nova automação**:
- Quando: **Quando chegar mensagem no WhatsApp**.
- Ação: chamar webhook, em `https://app.…/api/webhooks/deskcomm?client=<id do cliente>`.
- Segredo: o valor de `DESKCOMM_WEBHOOK_SECRET`.

Sem a regra, as respostas só são lidas na rodada de 15 minutos, e quem escreve primeiro não aparece no sistema.
Sem o `?client=<id>`, a leitura na hora funciona para quem já é contato, mas quem escreve primeiro continua de fora.

## 5. Número de WhatsApp
1. CRM › Conexões › **Conectar novo WhatsApp**. Isso cria o lugar do número; pode fechar a janela do QR.
2. O cliente entra no sistema e lê o QR em **Ajustes › WhatsApp**.
3. O número nasce em **modo de teste**: não sai mensagem do assistente para ninguém. Em Conexões › **Configurar acesso da IA**, autorize só os telefones de teste (com +55 e DDD).
4. **Liberar atendimento ao público** só no dia de ligar, depois do teste do passo 7.

## 6. O resto, em Ajustes e Assistente
- Nome de quem o assistente representa, horário de trabalho e conta Google (agenda).
- O que o assistente sabe: sem material sobre um assunto, ele não responde e passa a conversa para a pessoa.
- LinkedIn e caixas de e-mail, se fizerem parte do plano.

## 7. Teste antes de ligar
Com um telefone autorizado e a aprovação ligada:
- [ ] Escrever primeiro de um telefone que não é contato: aparece em Conversas em até 1 minuto (prova o passo 4).
- [ ] O rascunho fica em Hoje e nada chega antes de aprovar; aprovado, chega uma vez só.
- [ ] Duas mensagens seguidas recebem uma resposta só; áudio e foto são entendidos.
- [ ] Pedir reunião oferece horários livres; ao aprovar, o evento nasce na agenda com o link do Meet. Apagar o evento depois.
- [ ] Painel › Clientes: o cliente novo aparece sem alerta, e os outros continuam como estavam.

## Voltar atrás
Painel › cliente › **Pausar cliente**: o acesso é recusado e o robô para só para ele. Para soltar o número, no celular: WhatsApp › Aparelhos conectados › Sair.
