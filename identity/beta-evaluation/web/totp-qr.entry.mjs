import QRCode from 'qrcode';

export function createTotpQrDataUrl(totpUri) {
  return QRCode.toDataURL(totpUri, {
    errorCorrectionLevel: 'M',
    margin: 2,
    width: 256,
    color: { dark: '#111827', light: '#ffffff' },
  });
}
