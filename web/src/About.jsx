// About and contact page, plus the links the footer credit points to.
import {visibleLinks} from './about-links.js';

export function MadeBy({onOpen}) {
  return <button type="button" className="made-by" onClick={onOpen}>Made with <span className="made-by-heart" aria-label="love">♥</span> by Prax</button>;
}

export default function About({local = true}) {
  const links = visibleLinks();
  return <section className="about-page">
    <div className="about-card about-hero">
      <p className="eyebrow">About</p>
      <h2>A chess coach that explains the why.</h2>
      <p>AskTheMove pairs engine facts with plain-language coaching. Play a bot, review your game, and see what you missed and why it mattered. {local ? 'It runs in your browser, and your games stay on your device.' : 'Your games are saved to your account on this server.'}</p>
    </div>
    <div className="about-grid">
      <div className="about-card">
        <p className="eyebrow">Who makes it</p>
        <h3>Made with <span className="made-by-heart" aria-hidden="true">♥</span> by Prax</h3>
        <p>An independent project, built and run by one person in India. Feedback goes straight to the person who builds it.</p>
      </div>
      <div className="about-card">
        <p className="eyebrow">Contact</p>
        <h3>Say hello</h3>
        <ul className="about-links">
          {links.map(link => <li key={link.id}><a href={link.url} target="_blank" rel="noreferrer"><span>{link.label}</span><small>{link.handle}</small></a></li>)}
        </ul>
      </div>
    </div>
  </section>;
}
