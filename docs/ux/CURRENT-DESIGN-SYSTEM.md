# Sistema de design em vigor

## Site autenticado

A Central é a única interface web do StakeFrame. A composição segue a Prévia 8. Os estilos compartilhados ficam em `apps/web/src/product/central.css` e o tema das páginas em `apps/web/src/product/visual.css`. O seletor `.sf-modern` delimita o site autenticado. O painel administrativo, a entrada pública, o Mini App e o editor do Dot mantêm suas próprias estruturas.

| Papel          | Tema escuro | Tema claro |
| -------------- | ----------- | ---------- |
| Fundo          | `#0d0e13`   | `#ffffff`  |
| Cartões        | `#1b1e25`   | `#f5f6f9`  |
| Texto          | `#f4f5f7`   | `#161a24`  |
| Ação principal | `#3963fa`   | `#2c52dc`  |
| Ganho          | `#32cd83`   | `#078551`  |
| Perda          | `#ff646c`   | `#cf2b3c`  |

O site usa Inter variável local com numerais tabulares e piso de 12 px. A licença da fonte fica em `fonts/Inter-OFL.txt`. Campos e controles têm cantos de 9 px e os cartões principais usam 16 px.

## Navegação e acesso

- A barra superior reúne pesquisa, banca exibida, saldos, tema, privacidade, avisos e conta. A tecla `/` foca a busca quando o usuário está fora de campos e diálogos.
- No celular, os atalhos inferiores dão acesso a Painel, Apostas, Agenda, Tipsters e Bot. Durante o cadastro e a edição de bilhetes o rodapé fica livre para as ações do formulário.
- As seções de Tipsters, Análises, Bot, Banca e Apostas mantêm atalhos para os fluxos detalhados. Em Configurações, o índice de categorias aparece ao lado dos campos em telas largas.
- O Painel abre em `#overview` ou `#central/painel`. O resumo mensal fica em Análises. Os links de consulta e edição de bilhetes continuam válidos. A preferência antiga `central.enabled` não altera a navegação.
- A escolha do tema fica neste navegador. As preferências da Central, incluindo a banca e a ocultação de valores, continuam na conta. A seleção entre Polymarket e outras casas mantém USD e BRL separados.

## Estilos compartilhados

Os tokens de base ficam em `apps/web/src/product/tokens.css`. Os componentes de cadastro, edição e consulta reaproveitam `product.css`. Para o contexto histórico, consulte [as decisões de design](DESIGN-DECISIONS.md).
