// Shared ad catalogue for the PDF and HTML exporters. Lives in its own module
// (no heavy imports) so importing it never drags pdfmake + fonts along.

// DomineAqui products advertised through the PDF. Each carries its own QR (by
// slug, keyed into QR_CODES) plus copy, a CTA and the URL to display.
export interface AdProduct {
  slug: string;
  kicker: string;
  headline: string;
  body: string;
  cta: string;
  ctaUrl: string;
  displayUrl: string; // shown text, without the scheme
}

export const AD_PRODUCTS: AdProduct[] = [
  {
    slug: "manual",
    kicker: "MANUAL CLÍNICO",
    headline: "Dominou a APG? Agora domine a clínica.",
    body: "Centenas de patologias com aprofundamento fisiopatológico, imagens, diagnósticos diferenciais, semiologia e clínica — e farmacologia com os mecanismos de ação destrinchados. Da teoria à beira do leito, sem lacunas.",
    cta: "Acessar o Manual Clínico",
    ctaUrl: "https://domineaqui.com.br/ldpg-mnclinico",
    displayUrl: "domineaqui.com.br/manual-clinico",
  },
  {
    slug: "flashcards",
    kicker: "FLASHCARDS",
    headline: "Fixe de vez com repetição espaçada.",
    body: "Flashcards inteligentes com repetição espaçada e respostas comentadas e aprofundadas: você revisa no momento certo e não esquece mais o que estudou.",
    cta: "Ver os Flashcards",
    ctaUrl: "https://domineaqui.com.br/flashcards",
    displayUrl: "domineaqui.com.br/flashcards",
  },
  {
    slug: "questoes",
    kicker: "BANCO DE QUESTÕES",
    headline: "Treine com as questões das suas provas.",
    body: "Monte listas personalizadas e filtre por dificuldade, tópico, subtópico, período e matéria (SOI, HAM, IESC, MCM). Estude exatamente o que cai na sua faculdade.",
    cta: "Acessar o Banco de Questões",
    ctaUrl: "https://domineaqui.com.br/banco-questoes",
    displayUrl: "domineaqui.com.br/banco-questoes",
  },
  {
    slug: "cronogramas",
    kicker: "CRONOGRAMAS",
    headline: "Organize seus estudos sem se perder.",
    body: "Toda a ementa do curso está na plataforma. Saiba exatamente o que tem no período e monte cronogramas conforme o seu tempo, suas dificuldades, as matérias e o período em que você está.",
    cta: "Montar meu Cronograma",
    ctaUrl: "https://domineaqui.com.br/cronogramas",
    displayUrl: "domineaqui.com.br/cronogramas",
  },
  {
    slug: "provas",
    kicker: "PROVAS",
    headline: "Faça as provas da sua faculdade.",
    body: "Diversas provas anexadas para você resolver e imprimir, com respostas comentadas, aprofundadas e melhoradas.",
    cta: "Fazer as Provas",
    ctaUrl: "https://domineaqui.com.br/provas",
    displayUrl: "domineaqui.com.br/provas",
  },
  {
    slug: "materiais",
    kicker: "MARKETPLACE",
    headline: "Tudo num só lugar.",
    body: "Resumos para as principais provas (por período), vídeo-aulas individuais, flashcards e muito mais. Entre no marketplace e escolha o material certo para o seu momento.",
    cta: "Ver os Materiais",
    ctaUrl: "https://domineaqui.com.br/materiais",
    displayUrl: "domineaqui.com.br/materiais",
  },
];
