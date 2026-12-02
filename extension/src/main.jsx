import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import Popup from './popup/Popup.jsx';
import './popup/popup.css';

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <Popup />
  </StrictMode>
);
