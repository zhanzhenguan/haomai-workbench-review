import {forwardRef, useLayoutEffect, useRef, type VideoHTMLAttributes} from 'react';
import {privateVideoSource} from '../../utils/api';
import {queueVideo} from '../../utils/video-queue';
import {useCover} from '../../components/CoverImage';

/** No wrapper or styling: retain the existing video box, poster and controls. */
export const ManagedVideo = forwardRef<HTMLVideoElement, VideoHTMLAttributes<HTMLVideoElement>>(
  function ManagedVideo({src, poster, onError, ...props}, forwardedRef) {
    const ref = useRef<HTMLVideoElement | null>(null);
    const cover = useCover(poster, ref);
    const error = useRef(onError);
    error.current = onError;
    useLayoutEffect(() => {
      const video = ref.current;
      if (!video || !src) return;
      let visible = false, disposed = false, ready = false, failed = false;
      // A controls-only player must not reserve a connection while it is idle.
      let requested = !!props.autoPlay || !props.controls;
      let release: (() => void) | undefined, request: AbortController | undefined;
      let ownedBlob = '';
      const stop = () => {
        request?.abort();
        request = undefined;
        if (video.hasAttribute('src')) {
          video.pause();
          video.removeAttribute('src');
          video.load();
        }
        if (ownedBlob) URL.revokeObjectURL(ownedBlob);
        ownedBlob = '';
        ready = false;
        release?.();
        release = undefined;
      };
      const sync = () => {
        const topDialog = [...document.querySelectorAll<HTMLElement>('[role="dialog"][aria-modal="true"], [role="alertdialog"][aria-modal="true"]')]
          .filter(dialog=>dialog.getClientRects().length&&getComputedStyle(dialog).visibility==='visible').at(-1);
        // IntersectionObserver does not detect visibility:hidden or Radix's
        // hidden background below a dialog. Watch those ancestors as well.
        if (!visible || document.hidden || disposed || !video.getClientRects().length ||
            getComputedStyle(video).visibility !== 'visible' ||
            video.closest('[inert], [data-aria-hidden="true"]') ||
            topDialog&&!topDialog.contains(video)) { stop(); return; }
        if (!requested || failed || release || request || ready) return;
        const start = () => {
          const controller = new AbortController();
          request = controller;
          void privateVideoSource(src, controller.signal).then(source => {
            if (controller.signal.aborted || disposed) {
              if (source !== src) URL.revokeObjectURL(source);
              return;
            }
            ownedBlob = source !== src ? source : '';
            ready = true;
            // Native auth has finished downloading: playing this blob needs no
            // HTTP connection. Let the next preview download immediately.
            if (ownedBlob) { release?.(); release = undefined; }
            video.src = source;
            video.load();
            void video.play().catch(() => {});
          }).catch(() => {
            if (!controller.signal.aborted && !disposed) {
              fail();
              error.current?.({currentTarget: video, target: video} as any);
            }
          });
        };
        // Local sources never consume a browser HTTP connection.
        if (/^(blob:|data:|file:|haomai(?:-make)?:)/i.test(src)) start();
        else release = queueVideo(start);
      };
      const fail = () => { failed = true; stop(); };
      const activate = () => { failed = false; requested = true; sync(); };
      // Scrub-only hover previews used to preload their first frame. Explicitly
      // start then stop at loadeddata so preload=none still permits seeking.
      const firstFrame = () => { if (!props.autoPlay && !props.controls) video.pause(); };
      const observer = new IntersectionObserver(entries => {
        visible = entries.some(entry => entry.isIntersecting);
        sync();
      });
      observer.observe(video);
      const hidden = new MutationObserver(sync);
      for (let ancestor: Element | null = video; ancestor; ancestor = ancestor.parentElement)
        hidden.observe(ancestor, {attributes: true, attributeFilter: ['class','style','hidden','inert','data-aria-hidden']});
      // Some clone dialogs are plain overlays, without Radix's hidden markers.
      // Their mount/unmount must also release the covered player's connection.
      const dialogs = new MutationObserver(sync);
      dialogs.observe(document.body, {childList: true, subtree: true});
      video.addEventListener('pointerdown', activate);
      video.addEventListener('keydown', activate);
      video.addEventListener('play', activate);
      video.addEventListener('loadeddata', firstFrame);
      video.addEventListener('error', fail);
      document.addEventListener('visibilitychange', sync);
      return () => {
        disposed = true;
        observer.disconnect();
        hidden.disconnect();
        dialogs.disconnect();
        video.removeEventListener('pointerdown', activate);
        video.removeEventListener('keydown', activate);
        video.removeEventListener('play', activate);
        video.removeEventListener('loadeddata', firstFrame);
        video.removeEventListener('error', fail);
        document.removeEventListener('visibilitychange', sync);
        stop();
      };
    }, [src, props.autoPlay, props.controls]);
    return <video {...props} poster={cover} preload="none" onError={onError} ref={element => {
      ref.current = element;
      if (typeof forwardedRef === 'function') forwardedRef(element);
      else if (forwardedRef) forwardedRef.current = element;
    }}/>;
  },
);
