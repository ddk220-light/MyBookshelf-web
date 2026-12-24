import privacyText from '../../../../../docs/policy/privacy.md?raw';
import termsText from '../../../../../docs/policy/terms.md?raw';
import aboutText from '../../../../../docs/policy/about.md?raw';
import helpText from '../../../../../docs/policy/help.md?raw';
import { useLanguage, useMessages } from '../../i18n';
import { PanelPage } from './PanelPage';
import { PolicyBlocks, inline, parsePolicy, policySections } from './policyText';

// Privacy, Terms and About (plan section 10.1), from the approved texts in
// docs/policy. The texts are rendered as written. Their effective date is
// filled in when the bundle is built (shared/policy-effective-date.mjs), so
// the bundle never carries the placeholder. The About text is also the public
// /about page's (tools/seo/build-pages.mjs, plan C2).
//
// The texts stay in English in every app language (a policy is not
// translated until a reviewed translation exists): in Tamil or Hindi one line
// says so, in that language, and the English text carries lang="en".

function EnglishOnly() {
  const language = useLanguage(), m = useMessages();
  return language === 'en' ? null : <p className="english-only">{m.language.englishOnly}</p>;
}

function PolicyDocument({ text, name }: { text: string; name: string }) {
  const { title, intro, sections } = policySections(parsePolicy(text));
  return <PanelPage title={<span lang="en">{title || name}</span>} documentTitle={name} className="policy-page">
    <EnglishOnly />
    {intro.length > 0 && <div className="policy-intro" lang="en"><PolicyBlocks blocks={intro} idPrefix={name + '-intro'} /></div>}
    <div className="policy-sections" lang="en">
      {sections.map((section, index) => <section key={index} className="policy-section" aria-labelledby={`${name}-section-${index}`}>
        <h2 id={`${name}-section-${index}`}>{inline(section.heading)}</h2>
        <PolicyBlocks blocks={section.blocks} idPrefix={`${name}-${index}`} />
      </section>)}
    </div>
  </PanelPage>;
}

export function PrivacyPage() {
  return <PolicyDocument text={privacyText} name="Privacy" />;
}

/** Terms use the Privacy board's layout (plan section 9, row 29). */
export function TermsPage() {
  return <PolicyDocument text={termsText} name="Terms" />;
}

/** In-app Help page, opening in the same reading slot as Privacy, Terms, and About. */
export function HelpPage() {
  return <PolicyDocument text={helpText} name="Help" />;
}

/** About board: the name, the About text, then the Contact row. */
export function AboutPage() {
  const blocks = parsePolicy(aboutText);
  const facts: Array<[string, string]> = [];
  const body = blocks.filter(block => {
    if (block.type !== 'p') return block.type !== 'h1';
    const fact = /^(Contact):\s*(.+)$/.exec(block.text);
    if (fact) facts.push([fact[1], fact[2]]);
    return !fact;
  });
  return <PanelPage title="MyBookshelf" documentTitle="About" className="about-page">
    <EnglishOnly />
    <div className="policy-intro" lang="en"><PolicyBlocks blocks={body} idPrefix="about" /></div>
    <dl className="about-facts" lang="en">
      {facts.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{inline(value)}</dd></div>)}
    </dl>
  </PanelPage>;
}
