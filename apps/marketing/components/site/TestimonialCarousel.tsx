"use client";

import { useCallback, useEffect, useRef, useState } from "react";

export interface Testimonial {
    id: number;
    video?: string;
    poster?: string;
    quote?: string;
    author?: string;
}

/**
 * Minimal testimonial carousel: clean cards, small arrows and a thin progress line.
 * It scrolls natively (swipe on a phone, trackpad, keyboard) so nothing is hidden from search or screen readers.
 */
export function TestimonialCarousel({ items, lang }: { items: Testimonial[]; lang: "es" | "en" }) {
    const track = useRef<HTMLUListElement>(null);
    const [state, setState] = useState({ start: true, end: false, ratio: 0.25, pos: 0 });
    const es = lang === "es";

    const measure = useCallback(() => {
        const el = track.current;
        if (!el) return;
        const max = el.scrollWidth - el.clientWidth;
        setState({
            start: el.scrollLeft <= 2,
            end: max <= 2 || el.scrollLeft >= max - 2,
            ratio: Math.min(1, el.clientWidth / Math.max(el.scrollWidth, 1)),
            pos: max > 0 ? el.scrollLeft / max : 0,
        });
    }, []);

    useEffect(() => {
        measure();
        const el = track.current;
        if (!el) return;
        const ro = new ResizeObserver(measure);
        ro.observe(el);
        return () => ro.disconnect();
    }, [measure, items.length]);

    function move(dir: 1 | -1) {
        const el = track.current;
        if (!el) return;
        const card = el.querySelector("li");
        const step = (card?.getBoundingClientRect().width || el.clientWidth * 0.8) + 24;
        const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
        el.scrollBy({ left: dir * step, behavior: reduce ? "auto" : "smooth" });
    }

    const arrow = "grid size-11 place-items-center rounded-full border border-grafito/20 text-grafito transition hover:border-verde hover:text-verde focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-verde disabled:cursor-default disabled:opacity-30 disabled:hover:border-grafito/20 disabled:hover:text-grafito";

    return (
        <div>
            <ul
                ref={track}
                onScroll={measure}
                aria-label={es ? "Videos de pacientes" : "Patient videos"}
                className="-mx-5 flex snap-x snap-mandatory gap-6 overflow-x-auto scroll-smooth px-5 pb-2 [scrollbar-width:none] md:mx-0 md:px-0 [&::-webkit-scrollbar]:hidden"
            >
                {items.map((t) => (
                    <li key={t.id} className="flex w-[72%] shrink-0 snap-start flex-col gap-4 sm:w-[44%] lg:w-[calc((100%-4.5rem)/4)]">
                        {t.video ? (
                            <video src={t.video} poster={t.poster || undefined} controls playsInline preload="none" className="aspect-[9/16] w-full rounded-2xl bg-black object-cover ring-1 ring-grafito/10" />
                        ) : (
                            // eslint-disable-next-line @next/next/no-img-element
                            <img src={t.poster} alt={t.author || ""} className="aspect-[9/16] w-full rounded-2xl object-cover ring-1 ring-grafito/10" />
                        )}
                        {(t.quote || t.author) && (
                            <figure>
                                {t.quote && <blockquote className="font-serif text-lg leading-snug text-grafito">{t.quote}</blockquote>}
                                {t.author && <figcaption className="mt-2 text-[11px] font-semibold uppercase tracking-[0.16em] text-gris">{t.author}</figcaption>}
                            </figure>
                        )}
                    </li>
                ))}
            </ul>

            {items.length > 1 && (
                <div className="mt-8 flex items-center gap-6">
                    <div className="relative h-px flex-1 bg-grafito/15" aria-hidden="true">
                        <span className="absolute -top-px h-0.5 rounded-full bg-verde transition-[left] duration-200" style={{ width: `${Math.max(state.ratio, 0.12) * 100}%`, left: `${state.pos * (1 - Math.max(state.ratio, 0.12)) * 100}%` }} />
                    </div>
                    <div className="flex items-center gap-2">
                        <button type="button" onClick={() => move(-1)} disabled={state.start} aria-label={es ? "Videos anteriores" : "Previous videos"} className={arrow}>
                            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M15 5l-7 7 7 7" /></svg>
                        </button>
                        <button type="button" onClick={() => move(1)} disabled={state.end} aria-label={es ? "Videos siguientes" : "Next videos"} className={arrow}>
                            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M9 5l7 7-7 7" /></svg>
                        </button>
                    </div>
                </div>
            )}
        </div>
    );
}
