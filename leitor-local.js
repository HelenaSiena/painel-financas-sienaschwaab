/*
 * LEITOR LOCAL DE ARQUIVOS (v6.2)
 * Lê faturas, extratos e comprovantes no próprio aparelho, sem mandar o arquivo para servidor nenhum:
 *   CSV, TSV, TXT e OFX: texto puro.
 *   XLSX: o arquivo é um .zip; abre com o descompactador do navegador e lê a 1ª aba.
 *   PDF: pdf.js tira o texto; PDF escaneado (sem texto) passa pelo OCR.
 *   Foto (JPG, PNG, WEBP...): OCR com Tesseract, em português.
 * As bibliotecas ficam em libs/ (mesmo site, nada de CDN) e só são baixadas na primeira vez que forem usadas.
 * Devolve { linhas, obs } ou null quando o formato não é lido aqui (o motor então usa o Apps Script).
 */
(function () {
  'use strict';
  const BASE = new URL('libs/', location.href).href;
  let progresso = () => {};

  /* ---------------- texto -> linhas (mesmas regras do Codigo.gs) ---------------- */
  function parseNumero(val) {
    if (typeof val === 'number') return isFinite(val) ? val : 0;
    let s = String(val == null ? '' : val).trim().replace(/[R$\s]/g, '');
    if (!s) return 0;
    let neg = false;
    if (/^\(.*\)$/.test(s)) { neg = true; s = s.slice(1, -1); }
    if (/-$/.test(s)) { neg = true; s = s.slice(0, -1); }
    const v = s.indexOf(','), p = s.indexOf('.');
    if (v >= 0 && p >= 0) s = s.lastIndexOf(',') > s.lastIndexOf('.') ? s.replace(/\./g, '').replace(',', '.') : s.replace(/,/g, '');
    else if (v >= 0) s = s.replace(/\./g, '').replace(',', '.');
    const n = parseFloat(s);
    return isFinite(n) ? (neg ? -Math.abs(n) : n) : 0;
  }
  function normalizarData(txt) {
    const s = String(txt || '').trim();
    let m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (m) return `${m[1]}-${m[2]}-${m[3]}`;
    m = s.match(/^(\d{1,2})[\/.-](\d{1,2})(?:[\/.-](\d{2,4}))?(?:\s|$)/);
    if (!m) return '';
    const hoje = new Date();
    let ano = m[3] ? parseInt(m[3], 10) : hoje.getFullYear();
    if (ano < 100) ano += 2000;
    const dia = parseInt(m[1], 10), mes = parseInt(m[2], 10);
    if (mes < 1 || mes > 12 || dia < 1 || dia > 31) return '';
    if (!m[3] && mes > hoje.getMonth() + 2) ano -= 1;
    return `${ano}-${String(mes).padStart(2, '0')}-${String(dia).padStart(2, '0')}`;
  }
  function extrairParcela(desc) {
    const m = String(desc || '').match(/(?:parc(?:ela)?\.?\s*)?(\d{1,2})\s*(?:\/|de)\s*(\d{1,2})\s*$/i);
    if (!m) return '';
    const a = parseInt(m[1], 10), b = parseInt(m[2], 10);
    return (a >= 1 && a <= b && b <= 48) ? `${a}/${b}` : '';
  }
  function hojeIso() { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; }

  /** CSV simples com aspas. */
  function parseCsv(texto, sep) {
    const rows = []; let row = [], campo = '', aspas = false;
    for (let i = 0; i < texto.length; i++) {
      const c = texto[i];
      if (aspas) {
        if (c === '"') { if (texto[i + 1] === '"') { campo += '"'; i++; } else aspas = false; }
        else campo += c;
      } else if (c === '"') aspas = true;
      else if (c === sep) { row.push(campo); campo = ''; }
      else if (c === '\n' || c === '\r') {
        if (c === '\r' && texto[i + 1] === '\n') i++;
        row.push(campo); rows.push(row); row = []; campo = '';
      } else campo += c;
    }
    if (campo || row.length) { row.push(campo); rows.push(row); }
    return rows.filter(r => r.some(x => String(x).trim()));
  }

  /** Tabela (CSV ou planilha) -> linhas. Procura o cabeçalho nas primeiras 20 linhas (bancos põem título antes). */
  function lerTabela(rows) {
    if (!rows.length) return [];
    const achar = (head, nomes) => { for (let i = 0; i < head.length; i++) for (const n of nomes) if (head[i].indexOf(n) >= 0) return i; return -1; };
    let iData = -1, iDesc = -1, iValor = -1, iEntrada = -1, iSaida = -1, inicio = 0;
    for (let r = 0; r < Math.min(rows.length, 20); r++) {
      const head = rows[r].map(h => String(h).toLowerCase().trim());
      const d = achar(head, ['data', 'date']);
      const v = achar(head, ['valor', 'value', 'amount', 'quantia', 'r$']);
      const en = achar(head, ['entrada', 'crédito', 'credito']), sa = achar(head, ['saída', 'saida', 'débito', 'debito']);
      if (d >= 0 && (v >= 0 || (en >= 0 && sa >= 0))) {
        iData = d; iValor = v; iEntrada = en; iSaida = sa; inicio = r + 1;
        iDesc = achar(head, ['descri', 'lançamento', 'lancamento', 'histór', 'histor', 'estabelecimento', 'title', 'memo', 'detalhe']);
        break;
      }
    }
    if (iData < 0) { iData = 0; iDesc = 1; iValor = rows[0].length - 1; inicio = 0; } // sem cabeçalho
    const out = [];
    for (let r = inicio; r < rows.length; r++) {
      const row = rows[r];
      const data = normalizarData(row[iData]);
      let valor;
      if (iValor >= 0) { const t = String(row[iValor] == null ? '' : row[iValor]).trim(); if (!/\d/.test(t)) continue; valor = parseNumero(t); }
      else { const e = parseNumero(row[iEntrada]), s = parseNumero(row[iSaida]); if (!e && !s) continue; valor = Math.abs(s) - Math.abs(e); }
      if (!data || !valor) continue;
      const desc = String(iDesc >= 0 ? (row[iDesc] || '') : '').trim();
      if (/^(saldo|total)\b/i.test(desc)) continue;
      out.push({ data, descricao: desc, valor, parcela: extrairParcela(desc) });
    }
    // Extrato de conta: saídas vêm negativas. No painel despesa é positiva e entrada negativa,
    // então, se a maioria das linhas for negativa, inverte tudo (fatura de cartão já vem positiva).
    if (out.filter(l => l.valor < 0).length > out.filter(l => l.valor > 0).length) out.forEach(l => { l.valor = -l.valor; });
    return out;
  }
  function lerCsv(texto) {
    // Separador mais comum nas primeiras linhas (o banco pode pôr um título antes do cabeçalho).
    const inicio = texto.split(/\r?\n/).slice(0, 20).join('\n');
    const conta = s => inicio.split(s).length;
    const sep = conta('\t') > conta(';') && conta('\t') > conta(',') ? '\t' : (conta(';') >= conta(',') ? ';' : ',');
    return lerTabela(parseCsv(texto, sep));
  }
  function lerOfx(texto) {
    return texto.split(/<STMTTRN>/i).slice(1).map(b => {
      const tag = t => { const m = b.match(new RegExp('<' + t + '>([^<\\r\\n]*)', 'i')); return m ? m[1].trim() : ''; };
      const d = tag('DTPOSTED');
      if (d.length < 8) return null;
      const desc = tag('MEMO') || tag('NAME');
      return { data: `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}`, descricao: desc, valor: -(parseFloat(tag('TRNAMT').replace(',', '.')) || 0), parcela: extrairParcela(desc) };
    }).filter(Boolean);
  }

  /** Linhas de fatura: "07/12 MP*LOJA 170,00". */
  function lerTextoFatura(texto) {
    const out = [];
    String(texto || '').split(/\r?\n/).forEach(linha => {
      const m = linha.trim().match(/^(\d{1,2}\/\d{1,2}(?:\/\d{2,4})?)\s+(.+?)\s+(-?\s*R?\$?\s*-?[\d.]+,\d{2}-?)$/);
      if (!m) return;
      const desc = m[2].trim();
      if (/^(total|saldo|pagamento efetuado|subtotal)/i.test(desc)) return;
      const data = normalizarData(m[1]);
      if (data) out.push({ data, descricao: desc, valor: parseNumero(m[3].replace(/\s/g, '')), parcela: extrairParcela(desc) });
    });
    return out;
  }
  const MESES = { jan: 1, fev: 2, mar: 3, abr: 4, mai: 5, jun: 6, jul: 7, ago: 8, set: 9, out: 10, nov: 11, dez: 12 };
  function acharData(t) {
    let m = t.match(/(\d{1,2})[\/.-](\d{1,2})[\/.-](\d{4}|\d{2})(?!\d)/);
    if (m) return normalizarData(`${m[1]}/${m[2]}/${m[3]}`);
    m = t.match(/(\d{1,2})\s*(?:de\s*)?(jan|fev|mar|abr|mai|jun|jul|ago|set|out|nov|dez)[a-zç]*\.?\s*(?:de\s*)?(\d{4})/i);
    if (m) return `${m[3]}-${String(MESES[m[2].toLowerCase()]).padStart(2, '0')}-${String(m[1]).padStart(2, '0')}`;
    m = t.match(/(\d{4})-(\d{2})-(\d{2})/);
    return m ? m[0] : '';
  }
  function acharRecebedor(linhas, nome) {
    const ROTULO = /^(para|destino|recebedor|favorecido|benefici[aá]rio|estabelecimento|loja|nome do recebedor|quem recebeu)\b\s*:?\s*(.*)$/i;
    for (let i = 0; i < linhas.length; i++) {
      const m = linhas[i].match(ROTULO);
      if (!m) continue;
      for (const c of [m[2]].concat(linhas.slice(i + 1, i + 4))) {
        const v = String(c || '').replace(/^nome\s*:?\s*/i, '').trim();
        if (/[a-zà-ú]{3}/i.test(v) && !/^(cpf|cnpj|chave|institui|banco|ag[eê]ncia|conta)/i.test(v)) return v.slice(0, 60);
      }
    }
    const PULAR = /comprovante|documento|auxiliar|nota fiscal|nfc-?e|cupom|extrato|cnpj|cpf|ie:|inscri|endere|rua |av\.|avenida|cep|fone|tel|www|http|data|hora|via |autentica|^\d|banco|transa[cç]|pix|ag[eê]ncia|conta/i;
    for (let i = 0; i < Math.min(linhas.length, 12); i++) {
      const l = linhas[i];
      if (/[a-zà-ú]{3}/i.test(l) && !PULAR.test(l) && l.length >= 4) return l.slice(0, 60);
    }
    return String(nome || 'Comprovante').replace(/\.[^.]+$/, '').slice(0, 60);
  }
  /** Comprovante (mercado, Pix, maquininha): acha o valor total, a data e quem recebeu. */
  function lerComprovante(texto, nome) {
    const linhas = String(texto || '').split(/\r?\n/).map(l => l.replace(/\s+/g, ' ').trim()).filter(Boolean);
    if (!linhas.length) return [];
    const RX = /(?:R\$\s*)?(-?\d{1,3}(?:\.\d{3})*,\d{2}|-?\d+,\d{2})(?!\d)/g;
    const IGNORAR = /troco|tribut|imposto|lei\s*12\.?741|desconto|acr[eé]scimo|juros|multa|saldo|limite|tarifa|aprox|cpf|cnpj|quantidade|qtd|un\.?\s*x|x\s*\d+,\d{2}/i;
    const PESOS = [
      [/valor\s*(a\s*pagar|pago|total|da\s*compra|do\s*pix|da\s*transfer|transferido|do\s*pagamento|cobrado)/i, 6],
      [/total\s*(a\s*pagar|pago|geral|r\$)?/i, 5],
      [/^valor\b|\bvalor\s*:/i, 4],
      [/pagamento|cart[aã]o|d[eé]bito|cr[eé]dito|pix/i, 2]
    ];
    let melhor = null;
    linhas.forEach((l, i) => {
      if (IGNORAR.test(l) && !/valor\s*(a\s*pagar|pago|total)|total\s*a\s*pagar/i.test(l)) return;
      let peso = 0;
      PESOS.forEach(p => { if (!peso && p[0].test(l)) peso = p[1]; });
      if (/sub\s*-?total/i.test(l)) peso = Math.min(peso, 3);
      let achados = l.match(RX) || [];
      if (!achados.length && peso && linhas[i + 1]) achados = linhas[i + 1].match(RX) || [];
      achados.forEach(v => {
        const num = Math.abs(parseNumero(v.replace(/R\$\s*/, '')));
        if (!num) return;
        const c = { valor: num, peso, i };
        if (!melhor || c.peso > melhor.peso || (c.peso === melhor.peso && (peso ? c.i > melhor.i : c.valor > melhor.valor))) melhor = c;
      });
    });
    if (!melhor) return [];
    return [{ data: acharData(linhas.join('\n')) || hojeIso(), descricao: acharRecebedor(linhas, nome), valor: melhor.valor, parcela: '' }];
  }
  function lerTextoQualquer(texto, nome) {
    const fatura = lerTextoFatura(texto);
    if (fatura.length >= 2) return fatura;
    const comp = lerComprovante(texto, nome);
    return comp.length ? comp : fatura;
  }

  /* ---------------- arquivos ---------------- */
  function decodificar(buf) {
    try { return new TextDecoder('utf-8', { fatal: true }).decode(buf); }
    catch (e) { return new TextDecoder('windows-1252').decode(buf); } // CSV de banco brasileiro costuma vir assim
  }

  /** Abre o .zip do XLSX (sem biblioteca: usa o descompactador do próprio navegador). */
  async function abrirZip(buf) {
    const dv = new DataView(buf), u8 = new Uint8Array(buf);
    let fim = -1;
    for (let i = buf.byteLength - 22; i >= Math.max(0, buf.byteLength - 66000); i--) if (dv.getUint32(i, true) === 0x06054b50) { fim = i; break; }
    if (fim < 0) throw new Error('Planilha corrompida ou não é XLSX.');
    const total = dv.getUint16(fim + 10, true);
    let p = dv.getUint32(fim + 16, true);
    const arquivos = {};
    for (let n = 0; n < total; n++) {
      const metodo = dv.getUint16(p + 10, true), tam = dv.getUint32(p + 20, true);
      const lNome = dv.getUint16(p + 28, true), lExtra = dv.getUint16(p + 30, true), lCom = dv.getUint16(p + 32, true);
      const local = dv.getUint32(p + 42, true);
      const nome = new TextDecoder().decode(u8.subarray(p + 46, p + 46 + lNome));
      arquivos[nome] = { metodo, tam, local };
      p += 46 + lNome + lExtra + lCom;
    }
    return async (nome) => {
      const a = arquivos[nome];
      if (!a) return null;
      const ini = a.local + 30 + dv.getUint16(a.local + 26, true) + dv.getUint16(a.local + 28, true);
      const dados = u8.subarray(ini, ini + a.tam);
      if (a.metodo === 0) return new TextDecoder().decode(dados);
      if (a.metodo !== 8 || typeof DecompressionStream === 'undefined') throw new Error('Este aparelho não abre essa planilha.');
      const stream = new Blob([dados]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
      return await new Response(stream).text();
    };
  }
  /** Número de série do Excel -> dd/mm/aaaa. */
  function serialParaData(n) {
    const d = new Date(Math.round((n - 25569) * 864e5));
    return `${String(d.getUTCDate()).padStart(2, '0')}/${String(d.getUTCMonth() + 1).padStart(2, '0')}/${d.getUTCFullYear()}`;
  }
  async function lerXlsx(buf) {
    const ler = await abrirZip(buf);
    const xml = s => new DOMParser().parseFromString(s, 'application/xml');
    // 1ª aba na ordem do livro
    let caminho = 'xl/worksheets/sheet1.xml';
    const wb = await ler('xl/workbook.xml'), rels = await ler('xl/_rels/workbook.xml.rels');
    if (wb && rels) {
      const sh = xml(wb).getElementsByTagName('sheet')[0];
      const rid = sh && (sh.getAttribute('r:id') || sh.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'id'));
      const rel = Array.from(xml(rels).getElementsByTagName('Relationship')).find(r => r.getAttribute('Id') === rid);
      if (rel) { const t = rel.getAttribute('Target'); caminho = t.startsWith('/') ? t.slice(1) : 'xl/' + t.replace(/^\.\//, ''); }
    }
    const ss = await ler('xl/sharedStrings.xml');
    const textos = ss ? Array.from(xml(ss).getElementsByTagName('si')).map(si => Array.from(si.getElementsByTagName('t')).map(t => t.textContent).join('')) : [];
    const folha = await ler(caminho);
    if (!folha) throw new Error('Não achei a primeira aba da planilha.');
    const col = ref => { let n = 0; for (const ch of ref.replace(/\d+/g, '')) n = n * 26 + (ch.charCodeAt(0) - 64); return n - 1; };
    const rows = Array.from(xml(folha).getElementsByTagName('row')).map(r => {
      const out = [];
      Array.from(r.getElementsByTagName('c')).forEach(c => {
        const t = c.getAttribute('t'), v = c.getElementsByTagName('v')[0];
        let val = v ? v.textContent : '';
        if (t === 's') val = textos[parseInt(val, 10)] || '';
        else if (t === 'inlineStr') val = Array.from(c.getElementsByTagName('t')).map(x => x.textContent).join('');
        out[col(c.getAttribute('r') || 'A')] = val;
      });
      return Array.from(out, x => x == null ? '' : x);
    });
    // Datas do Excel chegam como número (ex.: 46012): converte na coluna de data
    const linhaCab = rows.findIndex(r => r.some(x => /data|date/i.test(String(x))));
    const iData = linhaCab >= 0 ? rows[linhaCab].findIndex(x => /data|date/i.test(String(x))) : 0;
    rows.forEach((r, i) => { if (i > linhaCab && /^\d{5}(\.\d+)?$/.test(String(r[iData] || ''))) r[iData] = serialParaData(parseFloat(r[iData])); });
    return lerTabela(rows);
  }

  /* ---------------- PDF e OCR (bibliotecas baixadas só quando precisa) ---------------- */
  let pdfjs = null;
  async function carregarPdf() {
    if (!pdfjs) {
      pdfjs = await import(BASE + 'pdf/pdf.min.mjs');
      pdfjs.GlobalWorkerOptions.workerSrc = BASE + 'pdf/pdf.worker.min.mjs';
    }
    return pdfjs;
  }
  /** Junta os pedaços de texto de cada página em linhas (mesma altura = mesma linha). */
  async function textoDoPdf(doc) {
    let tudo = '';
    for (let n = 1; n <= Math.min(doc.numPages, 30); n++) {
      const pg = await doc.getPage(n);
      const tc = await pg.getTextContent();
      const linhas = [];
      tc.items.forEach(it => {
        if (!it.str || !it.str.trim()) return;
        const y = it.transform[5], x = it.transform[4];
        let l = linhas.find(q => Math.abs(q.y - y) < 3);
        if (!l) { l = { y, partes: [] }; linhas.push(l); }
        l.partes.push({ x, s: it.str });
      });
      linhas.sort((a, b) => b.y - a.y).forEach(l => { tudo += l.partes.sort((a, b) => a.x - b.x).map(p => p.s.trim()).join(' ') + '\n'; });
    }
    return tudo;
  }
  let ocrWorker = null;
  async function ocr(imagem) {
    if (!ocrWorker) {
      progresso('Preparando leitura...');
      if (!window.Tesseract) await new Promise((ok, erro) => { const s = document.createElement('script'); s.src = BASE + 'ocr/tesseract.min.js'; s.onload = ok; s.onerror = () => erro(new Error('Sem internet para baixar o leitor.')); document.head.appendChild(s); });
      ocrWorker = await window.Tesseract.createWorker('por', 1, {
        workerPath: BASE + 'ocr/worker.min.js', corePath: BASE + 'ocr/', langPath: BASE + 'ocr/', gzip: true,
        logger: m => { if (m.status === 'recognizing text') progresso(`Lendo ${Math.round((m.progress || 0) * 100)}%`); }
      });
    }
    const r = await ocrWorker.recognize(imagem);
    return (r && r.data && r.data.text) || '';
  }
  async function lerPdf(buf, nome) {
    progresso('Abrindo PDF...');
    const lib = await carregarPdf();
    const doc = await lib.getDocument({ data: new Uint8Array(buf), cMapUrl: BASE + 'pdf/cmaps/', cMapPacked: true, isEvalSupported: false }).promise;
    const texto = await textoDoPdf(doc);
    if (texto.replace(/\s/g, '').length > 40) return lerTextoQualquer(texto, nome);
    // PDF escaneado: desenha as páginas e passa no OCR
    let tudo = '';
    for (let n = 1; n <= Math.min(doc.numPages, 4); n++) {
      progresso(`Lendo página ${n}...`);
      const pg = await doc.getPage(n);
      const vp = pg.getViewport({ scale: 2 });
      const c = document.createElement('canvas'); c.width = vp.width; c.height = vp.height;
      await pg.render({ canvasContext: c.getContext('2d'), viewport: vp }).promise;
      tudo += await ocr(c) + '\n';
    }
    return lerTextoQualquer(tudo, nome);
  }

  /** Lê o arquivo. null = formato que só o servidor lê (XLS antigo, ODS, Word...). */
  async function ler(file, aoProgresso) {
    progresso = typeof aoProgresso === 'function' ? aoProgresso : () => {};
    const nome = file.name || 'arquivo';
    const ext = (nome.split('.').pop() || '').toLowerCase();
    const tipo = (file.type || '').toLowerCase();
    try {
      let linhas;
      if (ext === 'csv' || ext === 'tsv' || tipo === 'text/csv') linhas = lerCsv(decodificar(await file.arrayBuffer()));
      else if (ext === 'ofx' || ext === 'qfx') linhas = lerOfx(new TextDecoder('windows-1252').decode(await file.arrayBuffer()));
      else if (ext === 'txt' || tipo === 'text/plain') linhas = lerTextoQualquer(decodificar(await file.arrayBuffer()), nome);
      else if (ext === 'xlsx' || tipo === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet') linhas = await lerXlsx(await file.arrayBuffer());
      else if (ext === 'pdf' || tipo === 'application/pdf') linhas = await lerPdf(await file.arrayBuffer(), nome);
      else if (/^image\/(jpe?g|png|webp|gif|bmp)$/.test(tipo)) { progresso('Lendo foto...'); linhas = lerTextoQualquer(await ocr(file), nome); }
      else return null;
      return { linhas, ext, obs: linhas.length ? '' : 'Arquivo guardado, mas nenhum valor foi reconhecido. Lance à mão pelo botão +.' };
    } finally { progresso = () => {}; }
  }

  window.SS_LEITOR = { ler, _testes: { lerCsv, lerOfx, lerTabela, lerTextoQualquer, parseNumero, normalizarData } };
})();
