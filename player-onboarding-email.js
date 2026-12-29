'use strict';

const LOGO = "https://res.cloudinary.com/daflot6fo/image/upload/v1736068036/bywcrrcqmcyczdyhjmdv.png";

const HOME = "https://www.fantasymmadness.com";

function escapeHtml(value) { return String(value ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"})[c]); }

function greeting(firstName) { const name = String(firstName ?? "").trim().slice(0, 100); return name ? `Hi ${name},` : "Hi there,"; }

function layout({preheader, title, intro, body, buttonLabel, buttonUrl, extra}) {
  const button = `<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="max-width:350px;margin:0 auto;"><tr><td align="center" bgcolor="#c81025" style="background-color:#c81025;border-radius:8px;"><a href="${escapeHtml(buttonUrl)}" style="display:block;padding:18px 16px;color:#ffffff;font-family:Arial,Helvetica,sans-serif;font-weight:bold;font-size:17px;line-height:22px;text-decoration:none;border:1px solid #e53243;border-radius:8px;mso-padding-alt:0;">${escapeHtml(buttonLabel)}</a></td></tr></table>`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(title)}</title></head>
<body style="margin:0;padding:0;background:#eceef1;font-family:Arial,Helvetica,sans-serif;-webkit-text-size-adjust:100%;-ms-text-size-adjust:100%;">
<div style="display:none;max-height:0;max-width:0;overflow:hidden;opacity:0;color:#eceef1;mso-hide:all;">${escapeHtml(preheader)}</div>
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" bgcolor="#eceef1" style="background-color:#eceef1;"><tr><td align="center" style="padding:24px 12px;">
<!--[if mso]><table role="presentation" width="600" align="center" cellpadding="0" cellspacing="0" border="0"><tr><td><![endif]-->
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#101319" style="max-width:600px;margin:auto;background-color:#101319;border:1px solid #292e38;border-radius:12px;overflow:hidden;">
<tr><td bgcolor="#e21930" style="height:6px;background-color:#e21930;font-size:0;line-height:6px;">&nbsp;</td></tr>
<tr><td align="center" bgcolor="#171b23" style="padding:25px 24px 20px;background-color:#171b23;border-bottom:1px solid #383138;">
<img src="${LOGO}" alt="FANTASY MMADNESS logo" width="88" style="display:block;width:88px;height:auto;margin:0 auto 12px;border:0;">
<div style="font-size:18px;line-height:24px;font-weight:800;letter-spacing:1px;color:#ffffff;">FANTASY <span style="color:#ff4857;">MMADNESS</span></div></td></tr>
<tr><td align="center" style="padding:28px 24px 8px;">
<div style="font-family:Arial,Helvetica,sans-serif;font-weight:900;font-size:30px;line-height:35px;letter-spacing:-0.5px;color:#ffffff;">${escapeHtml(title)}</div>
<div style="margin:10px 0 0;color:#f4c35a;font-size:14px;line-height:21px;font-weight:bold;letter-spacing:1.3px;">PREDICT THE FIGHT</div></td></tr>
<tr><td style="padding:16px 24px 10px;color:#e7e9ed;font-size:16px;line-height:25px;">
<p style="font-weight:bold;color:#ffffff;margin:0 0 12px;">${escapeHtml(intro)}</p><p style="margin:0 0 18px;">${escapeHtml(body)}</p></td></tr>
<tr><td align="center" style="padding:0 24px 10px;">${button}</td></tr>
${extra}
<tr><td bgcolor="#0a0d12" align="center" style="padding:22px 24px;background-color:#0a0d12;border-top:1px solid #30333b;">
<div style="color:#f4c35a;font-weight:bold;font-size:13px;line-height:20px;">BOXING &nbsp;·&nbsp; MMA &nbsp;·&nbsp; KICKBOXING<br>BARE KNUCKLE &nbsp;·&nbsp; PRO WRESTLING</div>
<p style="font-size:13px;line-height:21px;color:#b9bec8;margin:12px 0 0;"><a href="${HOME}" style="color:#ffffff;text-decoration:underline;font-weight:bold;">FANTASYMMADNESS.COM</a><br>Need help? <a href="mailto:contact@fantasymmadnesscom.com" style="color:#ffffff;text-decoration:underline;">Contact support</a>.</p>
</td></tr></table><!--[if mso]></td></tr></table><![endif]-->
</td></tr></table></body></html>`;
}

function welcomeEmail(firstName) {
  const hello = greeting(firstName);
  return {
    subject: "Welcome to FANTASY MMADNESS!",
    text: `${hello}\n\nYour account is ready. Step into the fight room, make your predictions and see how your picks stack up. Start with a free FM INSTANT PLAY challenge: ${HOME}/instant-play\n\nBrowse upcoming fights: ${HOME}/play\nVisit FANTASY MMADNESS: ${HOME}\nNeed help? contact@fantasymmadnesscom.com`,
    html: layout({preheader:"Your account is ready. Jump into FM INSTANT PLAY.",title:"WELCOME TO THE FIGHT ROOM.",intro:hello,body:"Your account is ready! Make your predictions, challenge your fight knowledge and see how your picks stack up. Start with a free FM INSTANT PLAY challenge.",buttonLabel:"PLAY FREE NOW →",buttonUrl:`${HOME}/instant-play`,extra:`<tr><td align="center" style="padding:8px 24px 28px;color:#b9bec8;font-size:14px;line-height:22px;"><a href="${HOME}/play" style="color:#f4c35a;font-weight:bold;text-decoration:underline;">Browse upcoming fights →</a></td></tr>`})
  };
}

function verificationEmail(firstName, verificationLink) {
  const hello = greeting(firstName);
  return { subject:"Verify your FANTASY MMADNESS account",
    text:`${hello}\n\nYou're one step away from the fight room. Confirm your email address to activate your account: ${verificationLink}\n\nAfter verification, sign in and explore FANTASY MMADNESS. If you didn't create an account, you can ignore this message.`,
    html:layout({preheader:"Confirm your email and get into the fight room.",title:"YOUR CORNER IS READY.",intro:hello,body:"You're one step away from the fight room. Confirm your email address to activate your FANTASY MMADNESS account, then sign in and start exploring.",buttonLabel:"VERIFY MY EMAIL →",buttonUrl:verificationLink,extra:`<tr><td style="padding:10px 24px 26px;color:#b9bec8;font-size:13px;line-height:21px;"><p style="margin:0 0 8px;">If the button doesn't work, copy this link into your browser:</p><a href="${escapeHtml(verificationLink)}" style="color:#f4c35a;text-decoration:underline;word-break:break-all;overflow-wrap:anywhere;">${escapeHtml(verificationLink)}</a><p style="margin:14px 0 0;">If you didn't create an account, you can safely ignore this email.</p></td></tr>`})
  };
}

module.exports = { welcomeEmail, verificationEmail };
