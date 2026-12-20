// Histórico de custos por produto: entradas (NF) com custo, por loja.
// Fonte: preco_analises (mesma base da Análise de Preço de Venda),
// com EAN/unidade/situação vindos de produtos.
import { sb, listar } from '../api.js?v=20261220a';
import * as ui from '../ui.js?v=20261220a';

const TAMANHO = 100;
const limparTermo = (t) => String(t || '').replace(/[%,()]/g, ' ').trim();

export async function render(raiz, ctx) {
  ctx.setTitulo('Histórico de Custos Por Produto');

  const lojas = await listar('arm_lojas', { ordem: 'nome' });
  const nomeLoja = new Map(lojas.map((l) => [l.id, l.nome]));

  let lojaId = '';              // '' = todas
  let termoCodigo = '';         // SKU/EAN
  let termoDescricao = '';
  let situacao = 'ativo';       // ativo | inativo | todos
  let campo = 'sku_ean';        // sku_ean | sku | ean
  let ordenar = 'data_desc';    // data_desc | data_asc | sku | descricao | custo_desc | custo_asc
  let fornecedor = null;        // { id, nome, documento, codigo }
  let carregados = [];
  let temMais = false;
  let pedido = 0;               // ignora respostas fora de ordem

  raiz.innerHTML = `
    <div class="cartao" style="margin-bottom:16px">
      <div class="grade grade-3" style="max-width:1200px">
        <label class="campo"><span>Estabelecimento</span>
          <select id="loja">
            <option value="" selected>Todas as lojas</option>
            ${lojas.map((l) => `<option value="${ui.esc(l.id)}">${ui.esc(l.nome)}</option>`).join('')}
          </select></label>
        <label class="campo"><span>Consultar por SKU/EAN</span>
          <input type="search" id="filtro-codigo" placeholder="SKU ou EAN"></label>
        <label class="campo"><span>Consultar pela descrição</span>
          <input type="search" id="filtro-descricao" placeholder="Descrição do produto"></label>
        <label class="campo"><span>Situação</span>
          <select id="situacao">
            <option value="ativo" selected>Ativos</option>
            <option value="inativo">Inativos</option>
            <option value="todos">Todos</option>
          </select></label>
        <label class="campo"><span>Consultar por</span>
          <select id="campo">
            <option value="sku_ean" selected>SKU e EAN</option>
            <option value="sku">Somente SKU</option>
            <option value="ean">Somente EAN</option>
          </select></label>
        <label class="campo"><span>Ordenar por</span>
          <select id="ordenar">
            <option value="data_desc" selected>Data entrada — mais recente</option>
            <option value="data_asc">Data entrada — mais antiga</option>
            <option value="sku">SKU</option>
            <option value="descricao">Descrição</option>
            <option value="custo_desc">Valor custo — maior</option>
            <option value="custo_asc">Valor custo — menor</option>
          </select></label>
        <label class="campo"><span>Fornecedor</span>
          <input type="search" id="busca-fornecedor"
                 placeholder="CNPJ, nome fantasia ou razão social"></label>
      </div>
    </div>

    <div class="cartao" id="painel-fornecedor" hidden style="margin-bottom:16px">
      <div class="sub" id="fornecedor-escolhido">Nenhum fornecedor selecionado.</div>
      <div id="resultado-fornecedor" style="margin-top:10px;max-height:260px;overflow:auto"></div>
    </div>

    <div class="cartao">
      <div class="cartao-topo">
        <h2>Histórico de custos</h2>
        <span class="sub" id="resumo"></span>
      </div>
      <div id="tabela"></div>
      <div class="linha-acoes" style="margin-top:12px;justify-content:center">
        <button type="button" class="botao-pequeno" id="mais" hidden>Carregar mais</button>
      </div>
    </div>`;

  const alvo = raiz.querySelector('#tabela');
  const resumo = raiz.querySelector('#resumo');
  const botaoMais = raiz.querySelector('#mais');
  const lojaSelect = raiz.querySelector('#loja');
  const filtroCodigo = raiz.querySelector('#filtro-codigo');
  const filtroDescricao = raiz.querySelector('#filtro-descricao');
  const situacaoSelect = raiz.querySelector('#situacao');
  const campoSelect = raiz.querySelector('#campo');
  const ordenarSelect = raiz.querySelector('#ordenar');
  const blocoFornecedor = raiz.querySelector('#painel-fornecedor');
  const buscaFornecedor = raiz.querySelector('#busca-fornecedor');
  const resultadoFornecedor = raiz.querySelector('#resultado-fornecedor');
  const fornecedorEscolhido = raiz.querySelector('#fornecedor-escolhido');

  // ---------------------------------------------------------------- consulta
  async function skusDoCodigo(termo) {
    // Resolve SKU/EAN para os SKUs do cadastro (a entrada guarda o SKU).
    let q = sb.from('produtos').select('sku').limit(10);
    if (campo === 'sku') q = q.eq('sku', termo);
    else if (campo === 'ean') q = q.eq('ean', termo);
    else q = q.or(`sku.eq.${termo},ean.eq.${termo}`);
    const { data, error } = await q;
    if (error) throw new Error(error.message);
    return (data || []).map((p) => p.sku);
  }

  async function pagina(offset) {
    let q = sb.from('preco_analises')
      .select('id, data, loja_id, sku, descricao, custo_atual, numero_nf, serie_nf, '
        + 'cod_fornecedor, fornecedor, embal_entrada, qtd_nf_entrada, '
        + 'produtos!inner(ean, unidade, ativo)');

    if (lojaId) q = q.eq('loja_id', lojaId);
    if (situacao !== 'todos') q = q.eq('produtos.ativo', situacao === 'ativo');
    if (termoDescricao) q = q.ilike('descricao', `%${limparTermo(termoDescricao)}%`);
    if (fornecedor) {
      if (fornecedor.codigo) q = q.eq('cod_fornecedor', String(fornecedor.codigo));
      else q = q.ilike('fornecedor', `%${limparTermo(fornecedor.nome)}%`);
    }
    if (termoCodigo) {
      const skus = await skusDoCodigo(limparTermo(termoCodigo));
      if (!skus.length) return [];
      q = q.in('sku', skus);
    }

    if (ordenar === 'data_asc') q = q.order('data', { ascending: true });
    else if (ordenar === 'sku') q = q.order('sku', { ascending: true }).order('data', { ascending: false });
    else if (ordenar === 'descricao') q = q.order('descricao', { ascending: true }).order('data', { ascending: false });
    else if (ordenar === 'custo_desc') q = q.order('custo_atual', { ascending: false });
    else if (ordenar === 'custo_asc') q = q.order('custo_atual', { ascending: true });
    else q = q.order('data', { ascending: false });
    q = q.order('id', { ascending: false });

    // 1 linha a mais para saber se há próxima página, sem count exato.
    const { data, error } = await q.range(offset, offset + TAMANHO);
    if (error) throw new Error(error.message);
    return data || [];
  }

  async function carregar(resetar) {
    const meuPedido = ++pedido;
    if (resetar) carregados = [];
    alvo.innerHTML = '<div class="carregando">Carregando…</div>';

    try {
      const linhas = await pagina(carregados.length);
      if (meuPedido !== pedido) return;
      temMais = linhas.length > TAMANHO;
      carregados = carregados.concat(linhas.slice(0, TAMANHO));
      desenhar();
    } catch (erro) {
      if (meuPedido !== pedido) return;
      alvo.innerHTML = `<div class="erro">${ui.esc(erro.message)}</div>`;
      botaoMais.hidden = true;
    }
  }

  function desenhar() {
    resumo.textContent = carregados.length
      ? `${ui.num(carregados.length, 0)} entrada(s) carregada(s)${temMais ? ' — há mais' : ''}`
      : '';

    if (!carregados.length) {
      alvo.innerHTML = ui.vazio('Nenhuma entrada encontrada com esses filtros.');
      botaoMais.hidden = true;
      return;
    }

    alvo.innerHTML = `
      <div class="tabela-rolagem"><table>
        <thead><tr>
          <th>SKU</th><th>EAN</th><th>Descrição</th><th>Un.</th><th>Loja</th>
          <th class="num">Valor<br>Custo</th><th>Data<br>Entrada</th>
          <th>Nº NF</th><th>Série<br>NF</th><th>Cód.<br>Fornec.</th>
          <th>Descrição fornecedor</th><th>Embal.<br>Entrada</th>
          <th class="num">Qtd NF<br>Entrada</th>
        </tr></thead>
        <tbody>
          ${carregados.map((l) => {
            const p = l.produtos || {};
            return `<tr>
              <td class="mono">${ui.esc(l.sku || '—')}</td>
              <td class="mono">${ui.esc(p.ean || '—')}</td>
              <td>${ui.esc(l.descricao || '—')}</td>
              <td>${ui.esc(p.unidade || '—')}</td>
              <td>${ui.esc((nomeLoja.get(l.loja_id) || '').replace(/^LOJA\s*/i, '') || '—')}</td>
              <td class="num">${ui.num(l.custo_atual, 2)}</td>
              <td>${ui.dataBR(l.data)}</td>
              <td class="mono">${ui.esc(l.numero_nf || '—')}</td>
              <td class="mono">${ui.esc(l.serie_nf || '—')}</td>
              <td class="mono">${ui.esc(l.cod_fornecedor || '—')}</td>
              <td>${ui.esc(l.fornecedor || '—')}</td>
              <td>${ui.esc(l.embal_entrada || '—')}</td>
              <td class="num">${l.qtd_nf_entrada == null ? '—' : ui.num(l.qtd_nf_entrada, 3)}</td>
            </tr>`;
          }).join('')}
        </tbody>
      </table></div>`;

    botaoMais.hidden = !temMais;
    botaoMais.textContent = `Carregar mais (${carregados.length} carregados)`;
  }

  // ------------------------------------------------------------------ filtros
  let temporizador = null;
  const agendar = () => {
    clearTimeout(temporizador);
    temporizador = setTimeout(() => carregar(true), 350);
  };

  lojaSelect.addEventListener('change', () => { lojaId = lojaSelect.value; carregar(true); });
  situacaoSelect.addEventListener('change', () => { situacao = situacaoSelect.value; carregar(true); });
  campoSelect.addEventListener('change', () => { campo = campoSelect.value; if (termoCodigo) carregar(true); });
  ordenarSelect.addEventListener('change', () => { ordenar = ordenarSelect.value; carregar(true); });
  filtroCodigo.addEventListener('input', () => { termoCodigo = filtroCodigo.value.trim(); agendar(); });
  filtroDescricao.addEventListener('input', () => { termoDescricao = filtroDescricao.value.trim(); agendar(); });
  botaoMais.addEventListener('click', () => carregar(false));

  // --------------------------------------------------------------- fornecedor
  function escolherFornecedor(f) {
    fornecedor = f;
    fornecedorEscolhido.innerHTML = `<strong>Fornecedor:</strong> ${ui.esc(f.nome)}`
      + (f.codigo ? ` <span class="sub">(código ${ui.esc(f.codigo)})</span>` : '')
      + (f.documento ? ` <span class="sub">(${ui.esc(f.documento)})</span>` : '')
      + ' · <a href="#" id="limpar-fornecedor">limpar</a>';
    const link = fornecedorEscolhido.querySelector('#limpar-fornecedor');
    link.addEventListener('click', (ev) => {
      ev.preventDefault();
      fornecedor = null;
      fornecedorEscolhido.textContent = 'Nenhum fornecedor selecionado.';
      resultadoFornecedor.innerHTML = '';
      blocoFornecedor.hidden = true;
      buscaFornecedor.value = '';
      carregar(true);
    });
    carregar(true);
  }

  async function procurarFornecedor(termo) {
    const t = limparTermo(termo);
    if (t.length < 2) {
      resultadoFornecedor.innerHTML = '<p class="sub">Digite ao menos 2 caracteres.</p>';
      return;
    }
    resultadoFornecedor.innerHTML = '<p class="sub">Procurando…</p>';
    try {
      const { data, error } = await sb.from('fornecedores')
        .select('id, razao_social, nome_fantasia, cnpj_cpf, codigo_fornecedor')
        .or(`razao_social.ilike.%${t}%,nome_fantasia.ilike.%${t}%,cnpj_cpf.ilike.%${t}%`)
        .order('razao_social')
        .limit(20);
      if (error) throw new Error(error.message);
      if (!data?.length) {
        resultadoFornecedor.innerHTML = '<p class="sub">Nenhum fornecedor encontrado.</p>';
        return;
      }
      resultadoFornecedor.innerHTML = `<div class="tabela-rolagem"><table>
        <thead><tr><th>Código</th><th>Razão social</th><th>Nome fantasia</th><th>CNPJ/CPF</th><th></th></tr></thead>
        <tbody>${data.map((f) => `<tr>
          <td class="mono">${ui.esc(f.codigo_fornecedor || '—')}</td>
          <td>${ui.esc(f.razao_social || '')}</td>
          <td>${ui.esc(f.nome_fantasia || '—')}</td>
          <td class="mono">${ui.esc(f.cnpj_cpf || '—')}</td>
          <td><button type="button" class="botao-pequeno"
                data-fornecedor="${ui.esc(f.id)}">Selecionar</button></td>
        </tr>`).join('')}</tbody>
      </table></div>`;
      for (const b of resultadoFornecedor.querySelectorAll('[data-fornecedor]')) {
        b.addEventListener('click', () => {
          const f = data.find((x) => x.id === b.dataset.fornecedor);
          if (!f) return;
          escolherFornecedor({
            id: f.id,
            nome: f.nome_fantasia || f.razao_social,
            documento: f.cnpj_cpf,
            codigo: f.codigo_fornecedor,
          });
          resultadoFornecedor.innerHTML = '';
        });
      }
    } catch (erro) {
      resultadoFornecedor.innerHTML = `<p class="sub">${ui.esc(erro.message)}</p>`;
    }
  }

  let temporizadorFornecedor = null;
  buscaFornecedor.addEventListener('input', () => {
    blocoFornecedor.hidden = false;
    clearTimeout(temporizadorFornecedor);
    temporizadorFornecedor = setTimeout(() => procurarFornecedor(buscaFornecedor.value), 350);
  });

  await carregar(true);
}
