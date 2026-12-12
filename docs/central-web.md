# Central web do StakeFrame

## Ativação e retorno

O botão **Nova interface** habilita a central para a conta autenticada. O menu no canto superior direito oferece **Voltar à interface clássica**. Essa escolha mantém os filtros, a ordem das colunas e os registros financeiros. O Mini App e o editor do Dot conservam sua navegação.

A central usa as rotas existentes de operações, bilhetes e relatórios. A ativação do bot continua na página de execução. Abrir a central, marcar avisos como lidos e mover um item para a lixeira preservam as posições na Polymarket.

## Como conferir os valores

- Em **Banca**, compare o patrimônio com a soma do disponível e das posições a mercado na mesma leitura. O resultado total desconta o capital inicial e os depósitos, e soma os saques.
- O **realizado** inclui vendas parciais e liquidações. As taxas conhecidas são exibidas à parte e entram uma única vez no resultado. A diferença para o patrimônio pode incluir variação a mercado e operações externas ao bot. O gráfico de patrimônio usa a banca inicial e a série realizada. Apenas o ponto final inclui a variação atual.
- Cada compra tem um identificador de ordem. Compras do mesmo ativo podem formar uma única posição. O custo ainda investido pode incluir frações pequenas demais para venda.
- O dia é o do evento em Brasília. Nos bilhetes múltiplos vale o primeiro evento confirmado. Bilhetes sem data permanecem no histórico e ficam fora dos totais por período.
- **Outras casas** considera bilhetes em reais. O campo de origem usa o vínculo com a caixa de entrada. Os depósitos e saques dessas casas continuam manuais.
- O histórico de apostas da Polymarket é limitado ao período da conta informado pelo executor. O endereço do tipster nunca identifica o titular. Uma troca sinalizada pelo sincronizador bloqueia a visão da Polymarket até regularização. A central não reconstrói carteiras apagadas nem recupera vínculos ausentes em registros antigos.
- Em **Origens**, os três canais de sinais ficam sem apostas atribuídas enquanto a integração estiver somente em leitura. A central não envia mensagens, resgates ou ordens.
- A lixeira da central é reversível. Para os bilhetes em reais, o ocultamento vale na lista da central. Para o bot, usa a anotação de arquivamento existente. As duas preservam o cálculo da banca.
- Os avisos incluem até cinco páginas recentes de recibos. As alterações de regras abrangem até 100 mudanças numéricas aceitas pela API web a partir desta versão.

## Publicação e reversão

O contrato da API está em `docs/openapi.json`. As preferências e o histórico ficam no JSON já existente em `core.onboarding_state.web_settings`. Nenhuma migração de esquema é necessária. Publique a API compatível antes de habilitar a interface. Não inclua arquivos da prévia offline.

Para reverter a experiência visual, use o menu da central e mantenha a API compatível. A versão anterior da API valida um objeto estrito. Antes de qualquer retorno completo daquela API, preserve os dados e prepare a compatibilidade com as chaves `central` e `changes`, inclusive para contas sem preferências antigas. Retornar somente o frontend não requer alterações nos dados.

## Verificação

Com a web de desenvolvimento disponível em `E2E_BASE_URL`, execute o teste da central com dados sintéticos.

```sh
pnpm exec playwright test --config tests/ux-capture/playwright.ux.config.ts capture.spec.ts -g "Central web"
```

Compare os números em **Painel**, **Apostas**, **Banca** e **Conciliação** para a mesma moeda e período. Confira o ajuste de colunas após recarregar, o retorno à interface clássica e o bloqueio de carteira em troca.
