/*
 * CONFIGURAÇÃO DO APP "PAINEL SS"
 * Preencha os campos abaixo (só aqui). Nada disto é senha: são identificadores públicos.
 *
 * execUrl  -> link do painel: Apps Script > Implantar > Gerenciar implantações > URL do app da Web (termina em /exec)
 * firebase -> Firebase > Configurações do projeto > Geral > Seus apps > app Web > "Configuração do SDK" (firebaseConfig)
 * vapidKey -> Firebase > Configurações do projeto > Cloud Messaging > Certificados push da Web > Par de chaves
 */
self.PAINEL_CONFIG = {
  execUrl: 'https://script.google.com/macros/s/AKfycbz-Xr1cG7zmaAqEMPc_4RKxhEgXdc2BWHEoBy0U9nf7qXUSn3LC67p6q8HC5EQlcyN5/exec',
  firebase: {
    apiKey: 'AIzaSyDNf5Yq9ak5s4vf8evjSC6u7ohubuuUleM',
    authDomain: 'painel-ss.firebaseapp.com',
    projectId: 'painel-ss',
    storageBucket: 'painel-ss.firebasestorage.app',
    messagingSenderId: '257148801947',
    appId: '1:257148801947:web:4230cf918738b28dfb473e'
  },
  // 'firestore': dados no Cloud Firestore, login por e-mail e senha (v6). Apague esta linha para voltar a usar a planilha.
  modo: 'firestore',
  vapidKey: 'BOrX2yrItBzcty4tzut2XuB4EI--SKS9wkKvPG5vmWh80AnIBwGLpw4b7sOkiaHzP0GQKq9ekd33z1Oq91EKxCE'
};
