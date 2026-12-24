import type { WelcomePreview } from '../platform.server';

/** A custom welcome template with sample order details filled in. */
function fillTemplate(template: string, botName: string) {
  return template
    .replace(/\{\{\s*customer_first_name\s*\}\}/gi, 'Ayse')
    .replace(/\{\{\s*order_number\s*\}\}/gi, '1212')
    .replace(/\{\{\s*product_names\s*\}\}/gi, 'Serum A and Cream B')
    .replace(/\{\{\s*product_count\s*\}\}/gi, '2')
    .replace(/\{\{\s*bot_name\s*\}\}/gi, botName.trim() || 'Recete');
}

/**
 * The welcome message as customers get it. An empty template sends Recete's
 * built-in welcome (workers.ts), so that is what is shown then; both get the
 * AI note a customer's first message has.
 */
export function WelcomePreviewText({
  template,
  botName,
  language,
  welcome,
}: {
  template: string;
  botName: string;
  language: string;
  welcome: WelcomePreview | null;
}) {
  const usesBuiltIn = !template.trim();
  const note = welcome?.aiNote[language];
  const text = usesBuiltIn
    ? (welcome?.builtIn[language] ?? null)
    : [fillTemplate(template, botName), note].filter(Boolean).join('\n\n');
  const samples = welcome?.sampleProducts || [];
  const caption = usesBuiltIn
    ? samples.length > 0
      ? `Recete's built-in message, sent when this field is empty. For one product it gives the usage notes; for several, a short line each and an invitation to ask. Shown here with ${samples.join(' and ')}.`
      : "Recete's built-in message, sent when this field is empty. Once your products have usage instructions, it lists the ones the customer ordered."
    : "Your message with sample order details. The AI note is added to a customer's first message.";

  return (
    <s-stack gap="small-200">
      <s-text type="strong">Preview</s-text>
      <s-text color="subdued">{caption}</s-text>
      {text ? (
        text.split(/\n{2,}/).map((block, index) => (
          <s-paragraph key={index}>
            {block.split('\n').map((line, lineIndex) => (
              <span key={lineIndex}>
                {lineIndex > 0 ? <br /> : null}
                {line.replace(/\*{1,2}([^*]+)\*{1,2}/g, '$1')}
              </span>
            ))}
          </s-paragraph>
        ))
      ) : (
        <s-paragraph color="subdued">The preview couldn&apos;t load.</s-paragraph>
      )}
    </s-stack>
  );
}
