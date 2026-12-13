import './style.css';
import { Game } from './game.ts';

const game = new Game(
  document.getElementById('game') as HTMLCanvasElement,
  document.getElementById('hud') as HTMLCanvasElement,
);
game.start();

// Handy for poking at the game from the browser console.
(window as unknown as { game: Game }).game = game;
