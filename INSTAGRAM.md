# Operação comercial do Closer AI

Execute com Node 24 ou superior. O painel local fica em http://localhost:3000/operacao.html. Para cada comércio, use um CLOSER_PROFILE e uma porta PORT próprios, como na configuração do WhatsApp. O CRM e os pedidos ficam em pipeline.sqlite no diretório do perfil. Preserve esse arquivo e as suas cópias de segurança.

## Instagram Direct e comentários

1. No Meta for Developers, configure um app com Instagram API with Instagram Login e conecte uma conta profissional do Instagram. Para a conta conectada, use o fluxo e as permissões documentados pela Meta. As permissões relevantes são instagram_business_basic, instagram_business_manage_messages e instagram_business_manage_comments.
2. Configure os valores abaixo no ambiente do processo. Para um único perfil, o arquivo .env do projeto também funciona. Se você opera vários perfis, use variáveis de ambiente específicas em cada processo e ajuste IG_PROFILE para o respectivo CLOSER_PROFILE.

| Variável | Valor |
|---|---|
| IG_PROFILE | Perfil conectado. O padrão é default. |
| IG_ACCOUNT_ID | ID da conta profissional do Instagram. |
| IG_ACCESS_TOKEN | Token da conta profissional autorizado para as operações. |
| IG_APP_SECRET | Segredo utilizado pela Meta para assinar o corpo do webhook. |
| IG_VERIFY_TOKEN | Texto secreto escolhido por você, igual no painel da Meta. |
| IG_GRAPH_VERSION | Versão Graph configurada no app, no formato vNN.0. |
| IG_WEBHOOK_PORT | Porta local exclusiva do webhook, por exemplo 3100. |
| IG_WHATSAPP_NUMBER | WhatsApp do comércio que roda nesse perfil, com DDI e DDD. |

3. Reinicie o Closer. Disponibilize via HTTPS somente a porta do webhook, por meio de um proxy ou túnel sob seu controle. Seu callback na Meta será https://seu-host/webhook/instagram. Mantenha a porta do painel e as rotas /api locais. Inscreva o app e a conta profissional nos campos messages e comments. Contas de clientes podem exigir App Review e Advanced Access.
4. Em Operação comercial, cadastre o ID de uma publicação ou Reel e uma palavra como QUERO. Ative o agente. Com uma conta de teste autorizada, comente a palavra e verifique a mensagem privada. Teste também uma DM de texto direta pedindo o WhatsApp.
5. Abra o link e envie a mensagem pré-preenchida sem remover o código CL. O CRM usa esse código para ligar o contato do WhatsApp ao lead do Instagram. Registre um pedido já pago com sua referência única, valor, data e percentual acordado. Marque se ele é elegível e registre o total estornado quando necessário.

A comissão é arredondada em centavos por pedido elegível sobre o valor recebido menos o estorno acumulado. Um ajuste de estorno recalcula a competência do pagamento original. O relatório é operacional e não efetua cobrança. A atribuição por código exige que o usuário envie o texto do link e pode ficar ausente se for editado. O cadastro de comentários usa o ID numérico da mídia, não o link público ou o shortcode.

A integração local mantém contexto recente de DM em memória e registra leads, opt-outs e pedidos no SQLite do perfil. Eventos recentes são processados a partir de webhooks assinados. A integração precisa de uma conta autorizada e de um callback HTTPS ativo para a validação real.

Documentação da Meta
- https://developers.facebook.com/documentation/business-messaging/instagram-messaging/
- https://developers.facebook.com/docs/instagram/platform/instagram-api/changelog/


## Conectar pelo painel e montar um fluxo

No app que usa Instagram API with Instagram Login, use o ID do aplicativo Instagram para IG_APP_ID. Se o segredo do login for diferente do segredo que assina os webhooks, use IG_OAUTH_APP_SECRET para o segredo Instagram e IG_APP_SECRET para o segredo do webhook. Configure um callback público HTTPS terminando em /oauth/instagram/callback como IG_REDIRECT_URI e adicione a mesma URL aos redirecionamentos autorizados na Meta. Aponte essa URL e /webhook/instagram para a porta IG_WEBHOOK_PORT no proxy. Deixe a porta do painel em localhost.

Exemplo de valores adicionais no .env

    IG_APP_ID=ID_DO_APP_INSTAGRAM
    IG_REDIRECT_URI=https://seu-host/oauth/instagram/callback
    IG_OAUTH_APP_SECRET=SEGREDO_DO_LOGIN_INSTAGRAM

Mantenha IG_APP_SECRET, IG_VERIFY_TOKEN, IG_GRAPH_VERSION, IG_WEBHOOK_PORT e IG_WHATSAPP_NUMBER preenchidos. IG_ACCOUNT_ID e IG_ACCESS_TOKEN são opcionais para o login pelo painel. Cada perfil fica vinculado à sua conta e a autorização pode ser renovada pelo botão no painel antes de expirar. O token é armazenado criptografado no banco local; mantenha o arquivo .env e o banco protegidos.

Após reiniciar, em Marketing clique em Conectar Instagram e autorize a conta profissional. Depois, você pode colar o link de um post ou Reel. O painel carrega publicações da conta por páginas, até 12 páginas por tentativa de resolver um link. Você também pode usar Carregar posts e Reels e selecionar uma mídia, ou inserir o ID numérico.

Salve palavra-chave, primeira DM e, se desejar, uma pergunta e uma mensagem de passagem. O comentário envia apenas a primeira DM. Os próximos passos são disparados quando a pessoa responde. Com pergunta configurada, uma nova resposta avança para o link. Pedidos de WhatsApp pulam a pergunta. Respostas simples de recusa interrompem aquela sequência, e um pedido explícito de parada desativa novas respostas automáticas para aquele contato. Se as duas etapas opcionais ficarem vazias, Rafael atende na DM.

Métricas mostram o estado mais recente das sequências registradas no perfil. Encaminhamento significa envio do link. A entrada efetiva no WhatsApp é registrada no CRM quando o lead envia a mensagem com o código.

