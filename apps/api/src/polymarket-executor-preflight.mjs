import { checkTradingWallet, connectTradingWallet } from './polymarket-executor-wallet.mjs';

const credentialFile = process.argv[2];
if (!credentialFile) {
  console.error('Informe o caminho do arquivo protegido de credenciais.');
  process.exit(2);
}

try {
  const client = await connectTradingWallet(credentialFile);
  const { restriction } = await checkTradingWallet(client);
  if (restriction) {
    console.error('A conta está autorizada apenas a encerrar posições.');
    process.exitCode = 3;
  } else {
    console.info(
      'Sessão autenticada, consulta de garantia concluída e conta habilitada para abertura.',
    );
  }
} catch {
  console.error('Falhou a verificação da carteira ou da sessão autenticada.');
  process.exitCode = 1;
}
