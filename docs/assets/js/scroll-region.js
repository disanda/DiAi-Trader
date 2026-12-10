function resetScrollRegion(region) {
    const left = region.scrollLeft;
    // Moving the content preserves its event listeners and cancels the old container's scrolling.
    const next = region.cloneNode(false);
    next.append(...region.childNodes);
    region.replaceWith(next);
    next.scrollLeft = left;
}
