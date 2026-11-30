export interface TemplateParts {
  subject: string;
  html: string;
  text: string;
}

const BRAND = 'NestJS Boilerplate';

function layout(title: string, body: string): string {
  return `<!doctype html>
<html>
  <body style="margin:0;padding:0;background:#f5f6f8;font-family:Inter,Arial,sans-serif;color:#1f2937">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="padding:32px 12px">
      <tr>
        <td align="center">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border-radius:12px;padding:32px">
            <tr><td style="font-size:18px;font-weight:700;padding-bottom:16px">${BRAND}</td></tr>
            <tr><td style="font-size:20px;font-weight:600;padding-bottom:12px">${title}</td></tr>
            <tr><td style="font-size:15px;line-height:1.6">${body}</td></tr>
            <tr><td style="font-size:12px;color:#6b7280;padding-top:24px">If you did not request this email, you can ignore it.</td></tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`;
}

function button(link: string, label: string): string {
  return `<p style="margin:24px 0"><a href="${link}" style="display:inline-block;background:#4f46e5;color:#ffffff;text-decoration:none;padding:12px 20px;border-radius:8px;font-weight:600">${label}</a></p>
<p style="font-size:13px;color:#6b7280;word-break:break-all">${link}</p>`;
}

export function verifyEmailTemplate(data: { name: string; link: string }): TemplateParts {
  return {
    subject: 'Verify your email address',
    html: layout(
      `Welcome, ${data.name}`,
      `<p>Confirm your email address to finish setting up your account.</p>${button(data.link, 'Verify email')}`,
    ),
    text: `Welcome, ${data.name}\n\nVerify your email address:\n${data.link}`,
  };
}

export function resetPasswordTemplate(data: { name: string; link: string }): TemplateParts {
  return {
    subject: 'Reset your password',
    html: layout(
      'Reset your password',
      `<p>Hi ${data.name}, we received a request to reset your password.</p>${button(data.link, 'Reset password')}`,
    ),
    text: `Hi ${data.name}\n\nReset your password:\n${data.link}`,
  };
}

export function invitationTemplate(data: {
  inviterName: string;
  contextName: string;
  contextType: 'company' | 'project';
  role: string;
  link: string;
}): TemplateParts {
  return {
    subject: `${data.inviterName} invited you to ${data.contextName}`,
    html: layout(
      'You have an invitation',
      `<p><strong>${data.inviterName}</strong> invited you to join the ${data.contextType} <strong>${data.contextName}</strong> as <strong>${data.role}</strong>.</p>${button(data.link, 'Accept invitation')}`,
    ),
    text: `${data.inviterName} invited you to ${data.contextName} as ${data.role}.\n\nAccept:\n${data.link}`,
  };
}

export function welcomeTemplate(data: { name: string; link: string }): TemplateParts {
  return {
    subject: `Welcome to ${BRAND}`,
    html: layout(
      `Welcome, ${data.name}`,
      `<p>Your account is ready. Create a project and invite your team.</p>${button(data.link, 'Open the app')}`,
    ),
    text: `Welcome, ${data.name}\n\nOpen the app:\n${data.link}`,
  };
}
