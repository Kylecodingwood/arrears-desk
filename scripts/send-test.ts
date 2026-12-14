import { sendEmail } from "../src/lib/email";

async function main() {
  const domain = process.env.EMAIL_RECEIVING_DOMAIN;
  const result = await sendEmail({
    to: "owner.test@example.com",
    subject: "ArrearsDesk test",
    text: "Hello, this is a test. Please reply to this email.",
    replyTo: `test@${domain}`,
  });
  console.log(result);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});